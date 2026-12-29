"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  base64ToUint8Array,
  uint8ArrayToBase64,
} from "@evoting/shared-crypto/base64";
import {
  finalizeBlindSignature,
  importBlindRsaPublicKey,
  prepareAndBlindToken,
} from "@evoting/shared-crypto/blind-rsa";
import {
  computeReceiptHash,
  encryptBallotChoice,
} from "@evoting/shared-crypto/rsa-oaep";
import {
  findStoredCardByNumber,
  parseEidCardFile,
  saveStoredCard,
  signChallengeWithCardKey,
  type VirtualIdCardFile,
} from "@/lib/client-eid";

export interface BallotOptionView {
  id: string;
  optionNumber: number;
  title: string;
  subtitleOrParty: string | null;
  isNoneOfAbove: boolean;
}

export interface ElectionBallotView {
  id: string;
  title: string;
  electionType: string;
  maxSelections: number;
  electionDate: string;
  status: string;
  isWithinWindow: boolean;
  publicKeyPem: string;
  ballotOptions: BallotOptionView[];
}

interface PendingUnblindedToken {
  preparedMsgB64: string;
  signatureB64: string;
}

const PENDING_TOKEN_PREFIX = "evoting_rfc9474_token_";

function getPendingTokenStorageKey(electionId: string): string {
  return `${PENDING_TOKEN_PREFIX}${electionId}`;
}

function readPendingToken(electionId: string): PendingUnblindedToken | null {
  try {
    const raw = window.sessionStorage.getItem(
      getPendingTokenStorageKey(electionId)
    );
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingUnblindedToken>;
    if (
      typeof parsed.preparedMsgB64 === "string" &&
      typeof parsed.signatureB64 === "string"
    ) {
      return {
        preparedMsgB64: parsed.preparedMsgB64,
        signatureB64: parsed.signatureB64,
      };
    }
    return null;
  } catch {
    return null;
  }
}

function writePendingToken(
  electionId: string,
  token: PendingUnblindedToken
): void {
  try {
    window.sessionStorage.setItem(
      getPendingTokenStorageKey(electionId),
      JSON.stringify(token)
    );
  } catch {
    // React state still holds the token if sessionStorage is unavailable
  }
}

function clearPendingToken(electionId: string): void {
  try {
    window.sessionStorage.removeItem(getPendingTokenStorageKey(electionId));
  } catch {
    // Ignore storage cleanup errors
  }
}

const VOTE_TYPE_LABELS: Record<string, string> = {
  PRESIDENTIAL: "Presidential",
  PARLIAMENTARY: "Parliamentary",
  REFERENDUM: "Referendum",
  LOCAL: "Local",
};

interface ElectionBallotClientProps {
  election: ElectionBallotView;
  ballotBoxUrl: string;
  relayUrl: string;
  isEligible: boolean;
  initialHasVoted: boolean;
  expectedCardNumber: string | null;
  initialCardLocked: boolean;
}

export function ElectionBallotClient({
  election,
  ballotBoxUrl,
  relayUrl,
  isEligible,
  initialHasVoted,
  expectedCardNumber,
  initialCardLocked,
}: ElectionBallotClientProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [hasVoted, setHasVoted] = useState(initialHasVoted);
  const [cardLocked, setCardLocked] = useState(initialCardLocked);
  const [selectedOptionId, setSelectedOptionId] = useState<string | null>(null);
  const [showPin2Modal, setShowPin2Modal] = useState(false);
  const [pin2, setPin2] = useState("");
  const [activeCard, setActiveCard] = useState<VirtualIdCardFile | null>(null);

  const [pendingToken, setPendingToken] =
    useState<PendingUnblindedToken | null>(null);
  const [acceptedReceiptHash, setAcceptedReceiptHash] = useState<string | null>(
    null
  );
  const [showReceipt, setShowReceipt] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [copiedReceipt, setCopiedReceipt] = useState(false);

  const sortedOptions = useMemo(() => {
    const regular = election.ballotOptions.filter((o) => !o.isNoneOfAbove);
    const noneOptions = election.ballotOptions.filter((o) => o.isNoneOfAbove);
    return [...regular, ...noneOptions];
  }, [election.ballotOptions]);

  useEffect(() => {
    if (expectedCardNumber) {
      setActiveCard(findStoredCardByNumber(expectedCardNumber));
    }
    const saved = readPendingToken(election.id);
    if (saved) {
      setPendingToken(saved);
    }
  }, [election.id, expectedCardNumber]);

  const selectedOption = sortedOptions.find(
    (opt) => opt.id === selectedOptionId
  );

  const isOpenForVoting =
    election.status === "ACTIVE" && election.isWithinWindow;

  const resultsUrl = `${ballotBoxUrl.replace(/\/+$/, "")}/results`;

  function clearTokenState() {
    clearPendingToken(election.id);
    setPendingToken(null);
  }

  async function handleCopyReceipt(receiptHash: string) {
    try {
      await navigator.clipboard.writeText(receiptHash);
      setCopiedReceipt(true);
      window.setTimeout(() => setCopiedReceipt(false), 2000);
    } catch {
      // Clipboard API may be blocked in non-secure contexts
    }
  }

  async function handleImportCardForSigning(
    e: React.ChangeEvent<HTMLInputElement>
  ) {
    setErrorMessage(null);
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      const text = await file.text();
      const parsed = parseEidCardFile(text);
      if (expectedCardNumber && parsed.cardNumber !== expectedCardNumber) {
        setErrorMessage(
          `This file does not match your signed-in card (${expectedCardNumber}).`
        );
        return;
      }
      saveStoredCard(parsed);
      setActiveCard(parsed);
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Unable to read the selected .eid file."
      );
    } finally {
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  }

  async function handleSignAndCast(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedOption) {
      setErrorMessage("Select an option before continuing.");
      return;
    }

    setErrorMessage(null);
    setIsSubmitting(true);

    try {
      let unblindedToken = pendingToken ?? readPendingToken(election.id);

      if (!unblindedToken) {
        if (!activeCard) {
          throw new Error(
            "Choose your .eid file to confirm this vote with PIN2."
          );
        }

        const cleanedPin2 = pin2.replace(/\D/g, "");
        if (cleanedPin2.length !== 5) {
          throw new Error("Enter your 5-digit PIN2.");
        }

        // Step 1: Fetch Authority Blind RSA public key & blind random 32-byte token locally
        const blindKeyRes = await fetch("/api/blind-public-key", {
          method: "GET",
          credentials: "omit",
          cache: "no-store",
        });
        const blindKeyData = (await blindKeyRes.json()) as {
          publicKeyPem?: string;
          error?: string;
        };
        if (!blindKeyRes.ok || !blindKeyData.publicKeyPem) {
          throw new Error(
            blindKeyData.error ?? "Unable to prepare your vote right now."
          );
        }

        const authorityPublicKey = await importBlindRsaPublicKey(
          blindKeyData.publicKeyPem
        );
        const { preparedMsg, blindedMsg, inv } =
          await prepareAndBlindToken(authorityPublicKey);

        // Request ECDSA signing challenge & sign with Virtual ID Card
        const challengeRes = await fetch(
          `/api/elections/${election.id}/sign-challenge`,
          {
            method: "POST",
            credentials: "same-origin",
          }
        );

        const challengeData = (await challengeRes.json()) as {
          alreadyClaimed?: boolean;
          locked?: boolean;
          challengeToken?: string;
          challenge?: string;
          error?: string;
        };

        if (challengeRes.status === 423 || challengeData.locked) {
          setCardLocked(true);
          setPin2("");
          throw new Error(
            "Your card is locked. Unlock it with your PUK on the sign-in page."
          );
        }

        if (!challengeRes.ok) {
          throw new Error(
            challengeData.error ?? "Unable to verify your eligibility."
          );
        }

        if (challengeData.alreadyClaimed) {
          setHasVoted(true);
          setShowPin2Modal(false);
          setPin2("");
          return;
        }

        if (!challengeData.challengeToken || !challengeData.challenge) {
          throw new Error("Unable to verify your card. Try again.");
        }

        const cardSignature = await signChallengeWithCardKey(
          activeCard.signPrivateKey,
          challengeData.challenge
        );

        // Authority verifies PIN2 & blind-signs token without seeing preparedMsg
        const blindSignRes = await fetch(
          `/api/elections/${election.id}/blind-sign`,
          {
            method: "POST",
            credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              blindedMsg: uint8ArrayToBase64(blindedMsg),
              pin2: cleanedPin2,
              cardSignature,
              challengeToken: challengeData.challengeToken,
            }),
          }
        );

        const blindSignData = (await blindSignRes.json()) as {
          alreadyClaimed?: boolean;
          locked?: boolean;
          blindSig?: string;
          error?: string;
        };

        setPin2("");

        if (blindSignRes.status === 423 || blindSignData.locked) {
          setCardLocked(true);
          throw new Error(
            "Your card is locked after 3 failed attempts. Unlock it with your PUK on the sign-in page."
          );
        }

        if (!blindSignRes.ok) {
          throw new Error(blindSignData.error ?? "Incorrect PIN2. Try again.");
        }

        if (blindSignData.alreadyClaimed) {
          setHasVoted(true);
          setShowPin2Modal(false);
          return;
        }

        if (!blindSignData.blindSig) {
          throw new Error("Unable to authorize your vote. Try again.");
        }

        // Unblind locally via finalize()
        const blindSigBytes = base64ToUint8Array(blindSignData.blindSig);
        const signatureBytes = await finalizeBlindSignature(
          authorityPublicKey,
          preparedMsg,
          blindSigBytes,
          inv
        );

        unblindedToken = {
          preparedMsgB64: uint8ArrayToBase64(preparedMsg),
          signatureB64: uint8ArrayToBase64(signatureBytes),
        };
        setPendingToken(unblindedToken);
        writePendingToken(election.id, unblindedToken);
      }

      // Encrypt vote locally with election RSA-OAEP public key & compute receiptHash
      const trimmedBallotBoxUrl = ballotBoxUrl.replace(/\/+$/, "");
      const trimmedRelayUrl = relayUrl.replace(/\/+$/, "");

      let electionPublicKeyPem = election.publicKeyPem;
      try {
        const pkRes = await fetch(
          `${trimmedBallotBoxUrl}/api/elections/${election.id}`,
          {
            method: "GET",
            credentials: "omit",
            cache: "no-store",
          }
        );
        if (pkRes.ok) {
          const pkData = (await pkRes.json()) as {
            election?: { publicKeyPem?: string };
          };
          if (pkData.election?.publicKeyPem) {
            electionPublicKeyPem = pkData.election.publicKeyPem;
          }
        }
      } catch {
        // Fall back to server-fetched publicKeyPem passed to component
      }

      const { encryptedVote } = await encryptBallotChoice(
        electionPublicKeyPem,
        selectedOption.id
      );
      const receiptHash = await computeReceiptHash(encryptedVote);

      // Zero-cookie cross-origin cast through the Stateless Mix-Relay
      const castRes = await fetch(`${trimmedRelayUrl}/relay/cast`, {
        method: "POST",
        credentials: "omit",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          electionId: election.id,
          preparedMsg: unblindedToken.preparedMsgB64,
          signature: unblindedToken.signatureB64,
          encryptedVote,
          receiptHash,
        }),
      });

      const castData = (await castRes.json()) as {
        status?: string;
        error?: string;
      };

      if (
        castRes.status !== 202 ||
        castData.status !== "QUEUED_FOR_MIX_BATCH"
      ) {
        if (castRes.status === 403) {
          clearTokenState();
        }
        throw new Error(
          castData.error ?? "Unable to submit your vote. Try again."
        );
      }

      clearTokenState();
      setAcceptedReceiptHash(receiptHash);
      setShowReceipt(false);
      setHasVoted(true);
      setSelectedOptionId(null);
      setShowPin2Modal(false);
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Unable to submit your vote. Try again."
      );
    } finally {
      setIsSubmitting(false);
    }
  }

  // Minimal Post-Vote Screen (never shows chosen candidate)
  if (acceptedReceiptHash) {
    return (
      <section className="mx-auto max-w-md rounded-2xl border border-[#E2E7EE] bg-white px-8 py-12 text-center">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-[#ECF6F1] text-[#1E6B4B]">
          <svg
            className="h-6 w-6"
            fill="none"
            viewBox="0 0 24 24"
            strokeWidth={2.2}
            stroke="currentColor"
            aria-hidden="true"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M4.5 12.75l6 6 9-13.5"
            />
          </svg>
        </div>

        <h1 className="mt-5 text-xl font-semibold text-[#111827]">
          Your vote has been accepted successfully.
        </h1>

        <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:justify-center">
          <Link
            href="/vote"
            className="inline-flex items-center justify-center rounded-lg bg-[#1D3E6A] px-5 py-2.5 text-sm font-medium text-white transition hover:bg-[#163154]"
          >
            Back to Votes
          </Link>
          <a
            href={resultsUrl}
            className="inline-flex items-center justify-center rounded-lg border border-[#E2E7EE] bg-white px-5 py-2.5 text-sm font-medium text-[#111827] transition hover:bg-[#F6F7F9]"
          >
            View Results
          </a>
        </div>

        <div className="mt-8 border-t border-[#E2E7EE] pt-5">
          <button
            type="button"
            onClick={() => setShowReceipt((prev) => !prev)}
            aria-expanded={showReceipt}
            className="text-xs font-medium text-[#5B6472] transition hover:text-[#1D3E6A]"
          >
            {showReceipt
              ? "Hide receipt code"
              : "Verify receipt (optional)"}
          </button>

          {showReceipt && (
            <div className="mt-3 rounded-xl border border-[#E2E7EE] bg-[#F6F7F9] p-4 text-left">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-[#5B6472]">
                  Receipt code
                </span>
                <button
                  type="button"
                  onClick={() => handleCopyReceipt(acceptedReceiptHash)}
                  className="rounded-md border border-[#E2E7EE] bg-white px-2.5 py-1 text-xs font-medium text-[#111827] transition hover:bg-[#EDF2F8]"
                >
                  {copiedReceipt ? "Copied" : "Copy"}
                </button>
              </div>
              <p className="mt-2 break-all font-mono text-xs tabular-nums text-[#111827] select-all">
                {acceptedReceiptHash}
              </p>
              <a
                href={resultsUrl}
                className="mt-3 inline-block text-xs font-medium text-[#1D3E6A] hover:underline"
              >
                Check on Results page
              </a>
            </div>
          )}
        </div>
      </section>
    );
  }

  if (!isEligible) {
    return (
      <section className="mx-auto max-w-md rounded-2xl border border-[#E2E7EE] bg-white px-8 py-12 text-center">
        <h1 className="text-xl font-semibold text-[#111827]">
          You are not eligible for this vote.
        </h1>
        <div className="mt-6">
          <Link
            href="/vote"
            className="inline-flex items-center justify-center rounded-lg border border-[#E2E7EE] bg-white px-5 py-2.5 text-sm font-medium text-[#111827] transition hover:bg-[#F6F7F9]"
          >
            Back to Votes
          </Link>
        </div>
      </section>
    );
  }

  // Return / reload state (never shows chosen candidate)
  if (hasVoted && !pendingToken) {
    return (
      <section className="mx-auto max-w-md rounded-2xl border border-[#E2E7EE] bg-white px-8 py-12 text-center">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-[#EDF2F8] text-[#1D3E6A]">
          <svg
            className="h-6 w-6"
            fill="none"
            viewBox="0 0 24 24"
            strokeWidth={2}
            stroke="currentColor"
            aria-hidden="true"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M4.5 12.75l6 6 9-13.5"
            />
          </svg>
        </div>
        <h1 className="mt-5 text-xl font-semibold text-[#111827]">
          You have already voted.
        </h1>
        <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:justify-center">
          <Link
            href="/vote"
            className="inline-flex items-center justify-center rounded-lg bg-[#1D3E6A] px-5 py-2.5 text-sm font-medium text-white transition hover:bg-[#163154]"
          >
            Back to Votes
          </Link>
          <a
            href={resultsUrl}
            className="inline-flex items-center justify-center rounded-lg border border-[#E2E7EE] bg-white px-5 py-2.5 text-sm font-medium text-[#111827] transition hover:bg-[#F6F7F9]"
          >
            View Results
          </a>
        </div>
      </section>
    );
  }

  if (!isOpenForVoting) {
    return (
      <section className="mx-auto max-w-md rounded-2xl border border-[#E2E7EE] bg-white px-8 py-12 text-center">
        <h1 className="text-xl font-semibold text-[#111827]">
          Voting is currently closed.
        </h1>
        <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:justify-center">
          <Link
            href="/vote"
            className="inline-flex items-center justify-center rounded-lg border border-[#E2E7EE] bg-white px-5 py-2.5 text-sm font-medium text-[#111827] transition hover:bg-[#F6F7F9]"
          >
            Back to Votes
          </Link>
          <a
            href={resultsUrl}
            className="inline-flex items-center justify-center rounded-lg bg-[#1D3E6A] px-5 py-2.5 text-sm font-medium text-white transition hover:bg-[#163154]"
          >
            View Results
          </a>
        </div>
      </section>
    );
  }

  const typeLabel =
    VOTE_TYPE_LABELS[election.electionType] ?? election.electionType;

  return (
    <section className="rounded-2xl border border-[#E2E7EE] bg-white p-6 sm:p-8">
      <div>
        <span className="inline-block rounded-full bg-[#EDF2F8] px-2.5 py-0.5 text-xs font-medium text-[#1D3E6A]">
          {typeLabel}
        </span>
        <h1 className="mt-2.5 text-2xl font-semibold tracking-tight text-[#111827]">
          {election.title}
        </h1>
        <p className="mt-1.5 text-sm text-[#5B6472]">
          Select one choice below.
        </p>
      </div>

      {cardLocked && (
        <div className="mt-5 rounded-lg border border-[#F5C6C2] bg-[#FEF3F2] px-4 py-3 text-sm text-[#B42318]">
          Your card is locked.{" "}
          <Link href="/login?locked=1" className="font-medium underline">
            Unlock with PUK
          </Link>
        </div>
      )}

      {errorMessage && !showPin2Modal && (
        <div
          role="alert"
          className="mt-5 rounded-lg border border-[#F5C6C2] bg-[#FEF3F2] px-4 py-3 text-sm text-[#B42318]"
        >
          {errorMessage}
        </div>
      )}

      <fieldset disabled={isSubmitting} className="mt-6">
        <legend className="sr-only">{election.title} choices</legend>
        <div className="space-y-2.5">
          {sortedOptions.map((option) => {
            const isSelected = selectedOptionId === option.id;
            return (
              <label
                key={option.id}
                className={`flex cursor-pointer items-center gap-3.5 rounded-xl border p-4 transition ${
                  isSelected
                    ? "border-[#1D3E6A] bg-[#EDF2F8]"
                    : option.isNoneOfAbove
                      ? "border-dashed border-[#CBD5E1] bg-[#F6F7F9] hover:border-[#94A3B8]"
                      : "border-[#E2E7EE] bg-white hover:border-[#C7D6EA]"
                }`}
              >
                <input
                  type="radio"
                  name={`ballot-${election.id}`}
                  value={option.id}
                  checked={isSelected}
                  onChange={() => {
                    setSelectedOptionId(option.id);
                    setErrorMessage(null);
                  }}
                  className="h-4 w-4 shrink-0 accent-[#1D3E6A]"
                />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-[#111827]">
                    {option.title}
                  </p>
                  {option.subtitleOrParty && (
                    <p className="mt-0.5 text-xs text-[#5B6472]">
                      {option.subtitleOrParty}
                    </p>
                  )}
                </div>
              </label>
            );
          })}
        </div>
      </fieldset>

      <div className="mt-6 flex justify-end">
        <button
          type="button"
          disabled={!selectedOption || isSubmitting || cardLocked}
          onClick={() => {
            setErrorMessage(null);
            setPin2("");
            setShowPin2Modal(true);
          }}
          className="rounded-lg bg-[#1D3E6A] px-6 py-3 text-sm font-medium text-white transition hover:bg-[#163154] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D3E6A] disabled:cursor-not-allowed disabled:opacity-50"
        >
          Cast Vote
        </button>
      </div>

      {/* Single Confirm Step Asking for 5-Digit PIN2 */}
      {showPin2Modal && selectedOption && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="pin2-dialog-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#111827]/40 p-4 backdrop-blur-[2px]"
        >
          <div className="w-full max-w-sm rounded-2xl border border-[#E2E7EE] bg-white p-6">
            <h2
              id="pin2-dialog-title"
              className="text-lg font-semibold text-[#111827]"
            >
              Confirm Your Vote
            </h2>

            <div className="mt-4 rounded-xl border border-[#E2E7EE] bg-[#F6F7F9] p-3.5">
              <p className="text-xs text-[#5B6472]">Selected choice</p>
              <p className="mt-0.5 text-sm font-semibold text-[#111827]">
                {selectedOption.title}
              </p>
              {selectedOption.subtitleOrParty && (
                <p className="text-xs text-[#5B6472]">
                  {selectedOption.subtitleOrParty}
                </p>
              )}
            </div>

            {errorMessage && (
              <div
                role="alert"
                className="mt-4 rounded-lg border border-[#F5C6C2] bg-[#FEF3F2] px-3.5 py-2.5 text-sm text-[#B42318]"
              >
                {errorMessage}{" "}
                {cardLocked && (
                  <Link href="/login?locked=1" className="font-medium underline">
                    Unlock with PUK
                  </Link>
                )}
              </div>
            )}

            <form onSubmit={handleSignAndCast} className="mt-5 space-y-4">
              {!pendingToken && !activeCard && (
                <div className="rounded-xl border border-[#C7D6EA] bg-[#EDF2F8] p-4">
                  <p className="text-xs text-[#111827]">
                    Choose your Virtual ID Card (.eid) file to confirm.
                  </p>
                  <label className="mt-2.5 inline-block cursor-pointer rounded-lg bg-[#1D3E6A] px-3 py-1.5 text-xs font-medium text-white transition hover:bg-[#163154]">
                    Choose .eid File
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".eid,.json,application/json"
                      onChange={handleImportCardForSigning}
                      className="hidden"
                    />
                  </label>
                </div>
              )}

              {!pendingToken && activeCard && (
                <div>
                  <label
                    htmlFor="ballot-pin2"
                    className="block text-sm font-medium text-[#111827]"
                  >
                    Enter 5-digit PIN2
                  </label>
                  <input
                    id="ballot-pin2"
                    type="password"
                    inputMode="numeric"
                    autoComplete="off"
                    maxLength={5}
                    value={pin2}
                    onChange={(e) =>
                      setPin2(e.target.value.replace(/\D/g, "").slice(0, 5))
                    }
                    placeholder="5 digits"
                    required
                    disabled={isSubmitting || cardLocked}
                    className="mt-2 block w-full rounded-lg border border-[#E2E7EE] bg-white px-4 py-3 font-mono text-lg tracking-[0.35em] tabular-nums text-[#111827] outline-none transition placeholder:font-sans placeholder:text-sm placeholder:tracking-normal placeholder:text-[#9CA3AF] focus:border-[#1D3E6A] focus:ring-2 focus:ring-[#1D3E6A]/15"
                  />
                </div>
              )}

              <div className="flex justify-end gap-2.5 pt-1">
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => {
                    setShowPin2Modal(false);
                    setPin2("");
                    setErrorMessage(null);
                  }}
                  className="rounded-lg border border-[#E2E7EE] bg-white px-4 py-2.5 text-sm font-medium text-[#5B6472] transition hover:bg-[#F6F7F9] hover:text-[#111827] disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={
                    isSubmitting ||
                    cardLocked ||
                    (!pendingToken && (!activeCard || pin2.length !== 5))
                  }
                  className="rounded-lg bg-[#1D3E6A] px-5 py-2.5 text-sm font-medium text-white transition hover:bg-[#163154] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D3E6A] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {isSubmitting ? "Submitting your vote..." : "Cast Vote"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </section>
  );
}
