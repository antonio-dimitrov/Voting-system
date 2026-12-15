"use client";

import { useEffect, useState } from "react";
import { encryptBallotChoice } from "@/lib/client-crypto";

export interface BallotOptionView {
  id: string;
  optionNumber: number;
  title: string;
  subtitleOrParty: string | null;
  isNoneOfAbove: boolean;
}

export interface VoterElectionEntry {
  eligibilityId: string;
  isEligible: boolean;
  hasVoted: boolean;
  votedAt: string | null;
  election: {
    id: string;
    title: string;
    electionType: string;
    maxSelections: number;
    electionDate: string;
    startTime: string;
    endTime: string;
    status: string;
    isWithinWindow: boolean;
    ballotOptions: BallotOptionView[];
  };
}

/**
 * Ephemeral in-memory confirmation state ONLY.
 * Core Security Invariant #4: NEVER persist candidate selection in localStorage,
 * sessionStorage, cookies, or the database.
 */
interface EphemeralVoteConfirmation {
  optionNumber: number;
  optionTitle: string;
  optionSubtitle: string | null;
  receiptHash: string;
  castAtHour: string;
}

const PENDING_KEY_PREFIX = "evoting_blind_key_";

function getPendingKeyStorageName(electionId: string): string {
  return `${PENDING_KEY_PREFIX}${electionId}`;
}

function readPendingVoterKey(electionId: string): string | null {
  try {
    return window.sessionStorage.getItem(getPendingKeyStorageName(electionId));
  } catch {
    return null;
  }
}

function writePendingVoterKey(electionId: string, voterKey: string): void {
  try {
    window.sessionStorage.setItem(
      getPendingKeyStorageName(electionId),
      voterKey
    );
  } catch {
    // React state still holds the key if sessionStorage is unavailable
  }
}

function clearPendingVoterKey(electionId: string): void {
  try {
    window.sessionStorage.removeItem(getPendingKeyStorageName(electionId));
  } catch {
    // Ignore storage cleanup errors
  }
}

interface VoterPortalClientProps {
  initialEntries: VoterElectionEntry[];
}

export function VoterPortalClient({ initialEntries }: VoterPortalClientProps) {
  const [entries, setEntries] = useState<VoterElectionEntry[]>(initialEntries);

  // Ephemeral React-only state for active ballot selection & post-vote confirmation
  const [openElectionId, setOpenElectionId] = useState<string | null>(() => {
    const firstVoteable = initialEntries.find(
      (entry) =>
        entry.isEligible &&
        !entry.hasVoted &&
        entry.election.status === "ACTIVE" &&
        entry.election.isWithinWindow
    );
    return firstVoteable?.election.id ?? null;
  });
  const [selectedOptions, setSelectedOptions] = useState<
    Record<string, string>
  >({});
  const [confirmingElectionId, setConfirmingElectionId] = useState<
    string | null
  >(null);
  const [pendingVoterKeys, setPendingVoterKeys] = useState<
    Record<string, string>
  >({});
  const [confirmations, setConfirmations] = useState<
    Record<string, EphemeralVoteConfirmation>
  >({});
  const [submittingElectionId, setSubmittingElectionId] = useState<
    string | null
  >(null);
  const [statusStep, setStatusStep] = useState<string | null>(null);
  const [errorByElection, setErrorByElection] = useState<
    Record<string, string>
  >({});
  const [copiedElectionId, setCopiedElectionId] = useState<string | null>(null);

  // Hydrate any interrupted in-flight blind voterKey from sessionStorage
  // (only if Phase A issued a key before Phase B completed; cleared immediately after cast)
  useEffect(() => {
    const recovered: Record<string, string> = {};
    for (const entry of initialEntries) {
      const savedKey = readPendingVoterKey(entry.election.id);
      if (savedKey) {
        recovered[entry.election.id] = savedKey;
      }
    }
    if (Object.keys(recovered).length > 0) {
      setPendingVoterKeys(recovered);
      const firstRecoveredId = Object.keys(recovered)[0];
      if (firstRecoveredId) {
        setOpenElectionId(firstRecoveredId);
      }
    }
  }, [initialEntries]);

  function clearKeyState(electionId: string) {
    clearPendingVoterKey(electionId);
    setPendingVoterKeys((prev) => {
      if (!(electionId in prev)) {
        return prev;
      }
      const next = { ...prev };
      delete next[electionId];
      return next;
    });
  }

  async function handleCopyReceipt(electionId: string, receiptHash: string) {
    try {
      await navigator.clipboard.writeText(receiptHash);
      setCopiedElectionId(electionId);
      window.setTimeout(() => {
        setCopiedElectionId((current) =>
          current === electionId ? null : current
        );
      }, 2500);
    } catch {
      // Clipboard API may be blocked in non-secure contexts
    }
  }

  async function handleConfirmAndCast(entry: VoterElectionEntry) {
    const electionId = entry.election.id;
    const chosenOptionId = selectedOptions[electionId];
    const chosenOption = entry.election.ballotOptions.find(
      (opt) => opt.id === chosenOptionId
    );

    if (!chosenOption) {
      setErrorByElection((prev) => ({
        ...prev,
        [electionId]: "Please select a ballot option before confirming.",
      }));
      return;
    }

    setErrorByElection((prev) => {
      const next = { ...prev };
      delete next[electionId];
      return next;
    });
    setSubmittingElectionId(electionId);

    try {
      // Step 1 (Phase A): Obtain one-time blind voter key via authenticated request
      let voterKey =
        pendingVoterKeys[electionId] ?? readPendingVoterKey(electionId);

      if (!voterKey) {
        setStatusStep(
          "Phase A: Claiming one-time anonymous voting key (authenticated)..."
        );
        const claimRes = await fetch(`/api/elections/${electionId}/claim-key`, {
          method: "POST",
          credentials: "same-origin",
        });

        const claimData = (await claimRes.json()) as {
          alreadyClaimed?: boolean;
          voterKey?: string;
          error?: string;
        };

        if (!claimRes.ok) {
          throw new Error(
            claimData.error ?? "Unable to issue a blind voting key."
          );
        }

        if (claimData.alreadyClaimed) {
          setEntries((prev) =>
            prev.map((item) =>
              item.election.id === electionId
                ? { ...item, hasVoted: true }
                : item
            )
          );
          setConfirmingElectionId(null);
          setOpenElectionId(null);
          return;
        }

        if (!claimData.voterKey) {
          throw new Error("Server did not return a blind voting key.");
        }

        voterKey = claimData.voterKey;
        // Keep raw voterKey ONLY in React state + sessionStorage during cast; cleared immediately after
        setPendingVoterKeys((prev) => ({ ...prev, [electionId]: voterKey! }));
        writePendingVoterKey(electionId, voterKey);
      }

      // Step 2 (Phase B Prep): Fetch election SPKI public key and encrypt locally in browser
      setStatusStep(
        "Phase B: Fetching election SPKI public key and encrypting ballot locally..."
      );
      const pkRes = await fetch(`/api/elections/${electionId}/public-key`, {
        method: "GET",
        credentials: "omit",
      });
      const pkData = (await pkRes.json()) as {
        publicKeyPem?: string;
        error?: string;
      };

      if (!pkRes.ok || !pkData.publicKeyPem) {
        throw new Error(
          pkData.error ?? "Unable to load election encryption public key."
        );
      }

      const { encryptedVote } = await encryptBallotChoice(
        pkData.publicKeyPem,
        chosenOption.id
      );

      // Step 3 (Phase B Cast): Unauthenticated anonymous cast with credentials: 'omit'
      setStatusStep(
        "Phase B: Submitting encrypted ballot anonymously (no session cookies)..."
      );
      const castRes = await fetch("/api/cast", {
        method: "POST",
        credentials: "omit",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          electionId,
          voterKey,
          encryptedVote,
        }),
      });

      const castData = (await castRes.json()) as {
        success?: boolean;
        receiptHash?: string;
        castAtHour?: string;
        error?: string;
      };

      if (!castRes.ok || !castData.success || !castData.receiptHash) {
        if (castRes.status === 403) {
          clearKeyState(electionId);
        }
        throw new Error(
          castData.error ?? "Encrypted ballot could not be cast."
        );
      }

      // Immediately clear raw voterKey from React state AND sessionStorage
      clearKeyState(electionId);

      // Record ephemeral post-vote confirmation ONLY in React memory (never persisted)
      setConfirmations((prev) => ({
        ...prev,
        [electionId]: {
          optionNumber: chosenOption.optionNumber,
          optionTitle: chosenOption.title,
          optionSubtitle: chosenOption.subtitleOrParty,
          receiptHash: castData.receiptHash!,
          castAtHour: castData.castAtHour ?? "",
        },
      }));

      setEntries((prev) =>
        prev.map((item) =>
          item.election.id === electionId ? { ...item, hasVoted: true } : item
        )
      );

      setSelectedOptions((prev) => {
        const next = { ...prev };
        delete next[electionId];
        return next;
      });
      setConfirmingElectionId(null);
      setOpenElectionId(null);
    } catch (err) {
      setErrorByElection((prev) => ({
        ...prev,
        [electionId]:
          err instanceof Error
            ? err.message
            : "An unexpected error occurred while casting your encrypted ballot.",
      }));
    } finally {
      setSubmittingElectionId(null);
      setStatusStep(null);
    }
  }

  return (
    <section className="mt-8">
      <h2 className="text-lg font-semibold text-slate-900">
        Your Election Eligibility Roll
      </h2>
      <p className="mt-1 text-sm text-slate-600">
        Ballots are encrypted in your browser using RSA-OAEP (SHA-256) and cast
        anonymously via a one-time blind voting key detached from your session.
      </p>

      <div className="mt-5 space-y-5">
        {entries.map((entry) => {
          const { election } = entry;
          const electionId = election.id;
          const hasPendingKey = Boolean(pendingVoterKeys[electionId]);
          const confirmation = confirmations[electionId];
          const isOpenForVoting =
            election.status === "ACTIVE" && election.isWithinWindow;
          const canVote =
            entry.isEligible &&
            isOpenForVoting &&
            (!entry.hasVoted || hasPendingKey) &&
            !confirmation;
          const isLockedRecorded =
            entry.isEligible &&
            entry.hasVoted &&
            !confirmation &&
            !hasPendingKey;
          const isExpanded = openElectionId === electionId && canVote;
          const selectedOptionId = selectedOptions[electionId] ?? null;
          const selectedOption = election.ballotOptions.find(
            (opt) => opt.id === selectedOptionId
          );
          const isConfirming = confirmingElectionId === electionId;
          const isSubmitting = submittingElectionId === electionId;
          const errorMessage = errorByElection[electionId];

          return (
            <div
              key={entry.eligibilityId}
              className="rounded-2xl border border-slate-200 bg-white p-6 shadow-2xs"
            >
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-700">
                      {election.electionType}
                    </span>
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                        election.status === "ACTIVE"
                          ? "bg-emerald-100 text-emerald-800"
                          : "bg-slate-100 text-slate-600"
                      }`}
                    >
                      {election.status}
                    </span>
                  </div>
                  <h3 className="mt-2 text-lg font-semibold text-slate-900">
                    {election.title}
                  </h3>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Election Date: {election.electionDate}
                  </p>
                </div>

                <div className="text-right text-xs font-semibold">
                  {!entry.isEligible ? (
                    <span className="inline-block rounded-lg bg-red-50 px-3 py-1.5 text-red-700">
                      Not Eligible
                    </span>
                  ) : confirmation || isLockedRecorded ? (
                    <span className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-50 px-3 py-1.5 text-emerald-800">
                      <span aria-hidden="true">🔒</span> Vote Recorded
                    </span>
                  ) : !isOpenForVoting ? (
                    <span className="inline-block rounded-lg bg-slate-100 px-3 py-1.5 text-slate-600">
                      {election.status === "ACTIVE"
                        ? "Voting Window Closed"
                        : `Not Open (${election.status})`}
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setOpenElectionId(isExpanded ? null : electionId);
                        setConfirmingElectionId(null);
                      }}
                      className="rounded-lg bg-sky-700 px-4 py-2 text-xs font-semibold text-white transition hover:bg-sky-800"
                    >
                      {isExpanded ? "Hide Ballot" : "Open Ballot"}
                    </button>
                  )}
                </div>
              </div>

              {/* Immediate Post-Vote Confirmation (Ephemeral React Memory Only) */}
              {confirmation && (
                <div className="mt-5 rounded-xl border border-emerald-200 bg-emerald-50/80 p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="text-sm font-bold uppercase tracking-wide text-emerald-900">
                      Encrypted Ballot Successfully Cast
                    </h4>
                    <span className="rounded-full bg-emerald-200/80 px-2.5 py-0.5 text-xs font-semibold text-emerald-900">
                      Anonymous &amp; Verified
                    </span>
                  </div>

                  <div className="mt-4 rounded-lg border border-emerald-200 bg-white p-4">
                    <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                      Your Selection (Shown Once in Ephemeral Memory)
                    </p>
                    <p className="mt-1 text-base font-bold text-slate-900">
                      #{confirmation.optionNumber} — {confirmation.optionTitle}
                    </p>
                    {confirmation.optionSubtitle && (
                      <p className="text-sm text-slate-600">
                        {confirmation.optionSubtitle}
                      </p>
                    )}
                  </div>

                  <div className="mt-4 rounded-lg border border-emerald-200 bg-white p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                        Cryptographic Receipt Hash
                      </p>
                      <button
                        type="button"
                        onClick={() =>
                          handleCopyReceipt(
                            electionId,
                            confirmation.receiptHash
                          )
                        }
                        className="rounded-md border border-slate-300 bg-slate-50 px-3 py-1 text-xs font-semibold text-slate-700 transition hover:bg-slate-100"
                      >
                        {copiedElectionId === electionId
                          ? "Copied!"
                          : "Copy Receipt"}
                      </button>
                    </div>
                    <p className="mt-2 break-all rounded-md bg-slate-900 px-3 py-2 font-mono text-xs text-emerald-300 select-all">
                      {confirmation.receiptHash}
                    </p>
                    {confirmation.castAtHour && (
                      <p className="mt-2 text-xs text-slate-500">
                        Ballot box hour bucket (anti-correlation):{" "}
                        <span className="font-mono">
                          {confirmation.castAtHour}
                        </span>
                      </p>
                    )}
                  </div>

                  <p className="mt-4 text-xs leading-relaxed text-emerald-900">
                    <strong>Anti-Coercion Notice:</strong> Save your receipt
                    hash now if you wish to verify ballot inclusion later. Your
                    candidate choice is never stored in the database or browser
                    storage and will disappear permanently when you refresh this
                    page or sign in again.
                  </p>
                </div>
              )}

              {/* Locked Return View (Refresh / Return Login) */}
              {isLockedRecorded && (
                <div className="mt-5 rounded-xl border border-slate-200 bg-slate-50 p-5">
                  <div className="flex items-start gap-3">
                    <span
                      aria-hidden="true"
                      className="mt-0.5 text-lg leading-none"
                    >
                      🔒
                    </span>
                    <div>
                      <h4 className="text-sm font-semibold text-slate-900">
                        Vote Recorded — Ballot Locked
                      </h4>
                      <p className="mt-1 text-sm text-slate-600">
                        Your participation in this election has been permanently
                        recorded. To protect ballot secrecy and prevent
                        coercion, your encrypted vote is decoupled from your
                        identity and your candidate choice cannot be displayed
                        again.
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {/* Active Ballot Interaction */}
              {isExpanded && (
                <div className="mt-6 border-t border-slate-100 pt-5">
                  {hasPendingKey && (
                    <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
                      Your one-time blind voting key is ready in this tab.
                      Select your choice and confirm to encrypt and cast your
                      ballot anonymously.
                    </div>
                  )}

                  {errorMessage && (
                    <div
                      role="alert"
                      className="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
                    >
                      {errorMessage}
                    </div>
                  )}

                  {statusStep && isSubmitting && (
                    <div className="mb-4 rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-900">
                      {statusStep}
                    </div>
                  )}

                  <fieldset disabled={isSubmitting}>
                    <legend className="text-sm font-semibold text-slate-900">
                      Select one option (max {election.maxSelections})
                    </legend>
                    <div className="mt-3 space-y-2.5">
                      {election.ballotOptions.map((option) => {
                        const isSelected = selectedOptionId === option.id;
                        return (
                          <label
                            key={option.id}
                            className={`flex cursor-pointer items-start gap-3.5 rounded-xl border p-4 transition ${
                              isSelected
                                ? "border-sky-600 bg-sky-50/60 ring-2 ring-sky-600/20"
                                : option.isNoneOfAbove
                                  ? "border-dashed border-slate-300 bg-slate-50/70 hover:border-slate-400"
                                  : "border-slate-200 bg-white hover:border-slate-300"
                            }`}
                          >
                            <input
                              type="radio"
                              name={`ballot-${electionId}`}
                              value={option.id}
                              checked={isSelected}
                              onChange={() => {
                                setSelectedOptions((prev) => ({
                                  ...prev,
                                  [electionId]: option.id,
                                }));
                                setConfirmingElectionId(null);
                              }}
                              className="mt-1 h-4 w-4 accent-sky-700"
                            />
                            <div className="flex-1">
                              <div className="flex items-center gap-2">
                                <span className="inline-flex h-6 min-w-6 items-center justify-center rounded-md bg-slate-900 px-1.5 font-mono text-xs font-bold text-white">
                                  {option.optionNumber}
                                </span>
                                <span className="text-sm font-semibold text-slate-900">
                                  {option.title}
                                </span>
                              </div>
                              {option.subtitleOrParty && (
                                <p className="mt-1 text-xs text-slate-600">
                                  {option.subtitleOrParty}
                                </p>
                              )}
                            </div>
                          </label>
                        );
                      })}
                    </div>
                  </fieldset>

                  {/* Final Review & Cryptographic Cast Confirmation */}
                  {!isConfirming ? (
                    <div className="mt-5 flex justify-end">
                      <button
                        type="button"
                        disabled={!selectedOption || isSubmitting}
                        onClick={() => setConfirmingElectionId(electionId)}
                        className="rounded-xl bg-sky-700 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-sky-800 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        Review &amp; Confirm Selection
                      </button>
                    </div>
                  ) : (
                    <div className="mt-5 rounded-xl border border-sky-200 bg-sky-50/80 p-5">
                      <h4 className="text-sm font-bold text-sky-950">
                        Confirm Your Encrypted Ballot
                      </h4>
                      <p className="mt-1 text-sm text-sky-900">
                        You selected:{" "}
                        <strong>
                          #{selectedOption?.optionNumber} —{" "}
                          {selectedOption?.title}
                        </strong>
                        {selectedOption?.subtitleOrParty
                          ? ` (${selectedOption.subtitleOrParty})`
                          : ""}
                      </p>
                      <p className="mt-2 text-xs text-sky-800">
                        Once confirmed, your browser will claim a one-time blind
                        key, encrypt your vote locally with the election&apos;s
                        RSA-OAEP public key, and submit it anonymously without
                        session cookies. This action cannot be undone.
                      </p>
                      <div className="mt-4 flex flex-wrap justify-end gap-3">
                        <button
                          type="button"
                          disabled={isSubmitting}
                          onClick={() => setConfirmingElectionId(null)}
                          className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-100 disabled:opacity-50"
                        >
                          Change Selection
                        </button>
                        <button
                          type="button"
                          disabled={isSubmitting}
                          onClick={() => handleConfirmAndCast(entry)}
                          className="rounded-lg bg-emerald-700 px-5 py-2 text-sm font-semibold text-white transition hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          {isSubmitting
                            ? "Encrypting & Casting..."
                            : "Encrypt & Cast Ballot"}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
