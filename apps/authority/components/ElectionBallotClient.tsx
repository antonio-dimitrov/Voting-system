"use client";

import { useEffect, useRef, useState } from "react";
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
  const [confirmation, setConfirmation] =
    useState<EphemeralVoteConfirmation | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [statusStep, setStatusStep] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [copiedReceipt, setCopiedReceipt] = useState(false);

  useEffect(() => {
    if (expectedCardNumber) {
      setActiveCard(findStoredCardByNumber(expectedCardNumber));
    }
    const saved = readPendingToken(election.id);
    if (saved) {
      setPendingToken(saved);
    }
  }, [election.id, expectedCardNumber]);

  const selectedOption = election.ballotOptions.find(
    (opt) => opt.id === selectedOptionId
  );

  const isOpenForVoting =
    election.status === "ACTIVE" && election.isWithinWindow;

  function clearTokenState() {
    clearPendingToken(election.id);
    setPendingToken(null);
  }

  async function handleCopyReceipt(receiptHash: string) {
    try {
      await navigator.clipboard.writeText(receiptHash);
      setCopiedReceipt(true);
      window.setTimeout(() => setCopiedReceipt(false), 2500);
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
          `Loaded card ${parsed.cardNumber} does not match your active card ${expectedCardNumber}.`
        );
        return;
      }
      saveStoredCard(parsed);
      setActiveCard(parsed);
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Unable to parse the selected .eid Virtual ID Card file."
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
      setErrorMessage("Please select a ballot option before signing.");
      return;
    }

    setErrorMessage(null);
    setIsSubmitting(true);

    try {
      let unblindedToken = pendingToken ?? readPendingToken(election.id);

      if (!unblindedToken) {
        if (!activeCard) {
          throw new Error(
            "Your Virtual ID Card was not found in this browser. Import your .eid file below to sign with PIN2."
          );
        }

        const cleanedPin2 = pin2.replace(/\D/g, "");
        if (cleanedPin2.length !== 5) {
          throw new Error("Please enter your 5-digit PIN2 to sign your ballot.");
        }

        // Step 1: Fetch Authority's Blind RSA public key & generate/blind random 32-byte token
        setStatusStep(
          "Step 1/5: Fetching Authority Blind RSA key & blinding random 32-byte token locally..."
        );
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
            blindKeyData.error ??
              "Unable to fetch the Authority Blind RSA public key."
          );
        }

        const authorityPublicKey = await importBlindRsaPublicKey(
          blindKeyData.publicKeyPem
        );
        const { preparedMsg, blindedMsg, inv } =
          await prepareAndBlindToken(authorityPublicKey);

        // Request ECDSA signing challenge & sign with Virtual ID Card
        setStatusStep(
          "Step 2/5: Requesting signing challenge & signing with Virtual ID Card..."
        );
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
            challengeData.error ??
              "Your Virtual ID Card is locked. Unlock it with your 8-digit PUK on the Login page."
          );
        }

        if (!challengeRes.ok) {
          throw new Error(
            challengeData.error ?? "Unable to issue a ballot signing challenge."
          );
        }

        if (challengeData.alreadyClaimed) {
          setHasVoted(true);
          setShowPin2Modal(false);
          setPin2("");
          return;
        }

        if (!challengeData.challengeToken || !challengeData.challenge) {
          throw new Error("Authority did not return a signing challenge.");
        }

        const cardSignature = await signChallengeWithCardKey(
          activeCard.signPrivateKey,
          challengeData.challenge
        );

        // Step 2 & 3: Send blindedMsg + PIN2 + cardSignature to Authority blind-sign
        setStatusStep(
          "Step 3/5: Authority verifying PIN2 & blind-signing token (cannot see preparedMsg)..."
        );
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

        // Always clear PIN2 immediately after submission
        setPin2("");

        if (blindSignRes.status === 423 || blindSignData.locked) {
          setCardLocked(true);
          throw new Error(
            blindSignData.error ??
              "Virtual ID Card locked after 3 failed PIN2 attempts. Unlock it with your 8-digit PUK on the Login page."
          );
        }

        if (!blindSignRes.ok) {
          throw new Error(
            blindSignData.error ?? "PIN2 blind signature request failed."
          );
        }

        if (blindSignData.alreadyClaimed) {
          setHasVoted(true);
          setShowPin2Modal(false);
          return;
        }

        if (!blindSignData.blindSig) {
          throw new Error("Authority did not return a blind signature.");
        }

        // Step 4: Unblind locally via finalize()
        setStatusStep(
          "Step 4/5: Unblinding RFC 9474 signature & encrypting ballot locally..."
        );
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

      // Step 5: Encrypt {"optionId", "nonce"} locally with election RSA-OAEP public key
      // and compute receiptHash = SHA-256(encryptedVote) locally.
      setStatusStep(
        "Step 5/5: Encrypting ballot with RSA-OAEP & sending anonymously to Stateless Mix-Relay (no cookies)..."
      );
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

      // Zero-cookie cross-origin cast through the Stateless Mix-Relay (port 3001)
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
          castData.error ??
            "Encrypted ballot could not be queued by the Mix-Relay."
        );
      }

      clearTokenState();
      setConfirmation({
        optionNumber: selectedOption.optionNumber,
        optionTitle: selectedOption.title,
        optionSubtitle: selectedOption.subtitleOrParty,
        receiptHash,
      });
      setHasVoted(true);
      setSelectedOptionId(null);
      setShowPin2Modal(false);
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "An unexpected error occurred while blind-signing and casting your ballot."
      );
    } finally {
      setIsSubmitting(false);
      setStatusStep(null);
    }
  }

  // Ephemeral Immediate Post-Vote Confirmation (Invariant #4)
  if (confirmation) {
    return (
      <section className="mt-8 rounded-2xl border border-emerald-200 bg-emerald-50/80 p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-bold uppercase tracking-wide text-emerald-900">
            Encrypted Ballot Successfully Cast
          </h2>
          <span className="rounded-full bg-emerald-200/80 px-2.5 py-0.5 text-xs font-semibold text-emerald-900">
            RFC 9474 Blind-Signed &amp; Anonymous
          </span>
        </div>

        <div className="mt-4 rounded-xl border border-emerald-200 bg-white p-4">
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

        <div className="mt-4 rounded-xl border border-emerald-200 bg-white p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Cryptographic Receipt Hash (SHA-256 of Ciphertext)
            </p>
            <button
              type="button"
              onClick={() => handleCopyReceipt(confirmation.receiptHash)}
              className="rounded-md border border-slate-300 bg-slate-50 px-3 py-1 text-xs font-semibold text-slate-700 transition hover:bg-slate-100"
            >
              {copiedReceipt ? "Copied!" : "Copy Receipt"}
            </button>
          </div>
          <p className="mt-2 break-all rounded-md bg-slate-900 px-3 py-2 font-mono text-xs text-emerald-300 select-all">
            {confirmation.receiptHash}
          </p>
        </div>

        <div className="mt-4 rounded-xl border border-sky-200 bg-sky-50/90 p-4 text-xs leading-relaxed text-sky-950">
          Your encrypted ballot has been anonymized by the Relay and queued for
          the next shuffled batch. You can verify your receipt on /results after
          polls close.
        </div>

        <p className="mt-4 text-xs leading-relaxed text-emerald-900">
          <strong>Anti-Coercion Notice:</strong> Save your receipt hash now to
          verify ballot inclusion on the{" "}
          <a
            href={`${ballotBoxUrl.replace(/\/+$/, "")}/results`}
            className="font-bold underline"
          >
            Public Results Board
          </a>
          . Your candidate choice is never stored in either database or browser
          storage and will disappear permanently when you refresh this page or
          sign in again.
        </p>

        <div className="mt-6 flex flex-wrap gap-3">
          <Link
            href="/vote"
            className="inline-flex rounded-xl bg-emerald-700 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-emerald-800"
          >
            Return to Election Roll
          </Link>
          <a
            href={`${ballotBoxUrl.replace(/\/+$/, "")}/results`}
            className="inline-flex rounded-xl border border-emerald-700 bg-white px-5 py-2.5 text-sm font-semibold text-emerald-800 transition hover:bg-emerald-50"
          >
            Verify Receipt on Ballot Box →
          </a>
        </div>
      </section>
    );
  }

  if (!isEligible) {
    return (
      <section className="mt-8 rounded-2xl border border-red-200 bg-red-50 p-6">
        <h2 className="text-base font-semibold text-red-900">
          Not Eligible for This Election
        </h2>
        <p className="mt-1 text-sm text-red-800">
          Your citizen record is not marked eligible to vote in this election.
        </p>
      </section>
    );
  }

  if (hasVoted && !pendingToken) {
    return (
      <section className="mt-8 rounded-2xl border border-slate-200 bg-slate-50 p-6">
        <div className="flex items-start gap-3">
          <span aria-hidden="true" className="text-xl leading-none">
            🔒
          </span>
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Vote Recorded — Ballot Locked
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              Your participation in this election has been permanently recorded.
              To protect ballot secrecy and prevent coercion, your encrypted
              vote is isolated on the Ballot Box service and your candidate
              choice cannot be displayed again.
            </p>
          </div>
        </div>
      </section>
    );
  }

  if (!isOpenForVoting) {
    return (
      <section className="mt-8 rounded-2xl border border-slate-200 bg-slate-50 p-6">
        <h2 className="text-base font-semibold text-slate-900">
          Voting Not Currently Open ({election.status})
        </h2>
        <p className="mt-1 text-sm text-slate-600">
          This election is outside its active voting window.
        </p>
      </section>
    );
  }

  return (
    <section className="mt-8 rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-4">
        <div>
          <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-800">
            {election.electionType} • {election.status}
          </span>
          <p className="mt-2 text-xs text-slate-500">
            Select one option below, then click{" "}
            <strong>Confirm &amp; Cast</strong> to blind-sign with your 5-digit
            PIN2 and submit anonymously via the Stateless Mix-Relay.
          </p>
        </div>
        {expectedCardNumber && (
          <span className="rounded-lg bg-slate-900 px-3 py-1.5 font-mono text-xs font-semibold text-emerald-300">
            Card: {expectedCardNumber}
          </span>
        )}
      </div>

      {pendingToken && (
        <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
          Your unblinded RFC 9474 ballot signature is ready in this tab. Select
          your choice and click <strong>Confirm &amp; Cast</strong> to encrypt
          and submit it anonymously to the Ballot Box.
        </div>
      )}

      {cardLocked && (
        <div className="mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          Your Virtual ID Card is locked.{" "}
          <Link href="/login" className="font-semibold underline">
            Go to Login to unlock it with your 8-digit PUK
          </Link>
          .
        </div>
      )}

      {errorMessage && !showPin2Modal && (
        <div
          role="alert"
          className="mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          {errorMessage}
        </div>
      )}

      <fieldset disabled={isSubmitting} className="mt-5">
        <legend className="text-sm font-semibold text-slate-900">
          Official Ballot Options (max {election.maxSelections})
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
                  name={`ballot-${election.id}`}
                  value={option.id}
                  checked={isSelected}
                  onChange={() => {
                    setSelectedOptionId(option.id);
                    setErrorMessage(null);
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

      <div className="mt-6 flex justify-end">
        <button
          type="button"
          disabled={!selectedOption || isSubmitting || cardLocked}
          onClick={() => {
            setErrorMessage(null);
            setPin2("");
            setShowPin2Modal(true);
          }}
          className="rounded-xl bg-emerald-700 px-6 py-3 text-sm font-semibold text-white transition hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-50"
        >
          Confirm &amp; Cast
        </button>
      </div>

      {/* PIN2 Digital Signature & Blind RSA Modal */}
      {showPin2Modal && selectedOption && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="pin2-dialog-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-xs"
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
            <p className="text-xs font-semibold uppercase tracking-widest text-emerald-700">
              RFC 9474 Blind Signature &amp; PIN2 Authorization
            </p>
            <h2
              id="pin2-dialog-title"
              className="mt-1 text-xl font-bold text-slate-900"
            >
              Sign &amp; Cast Encrypted Ballot
            </h2>

            <div className="mt-4 rounded-xl border border-sky-200 bg-sky-50/80 p-4">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-sky-800">
                Selected Choice
              </p>
              <p className="mt-1 text-sm font-bold text-sky-950">
                #{selectedOption.optionNumber} — {selectedOption.title}
              </p>
              {selectedOption.subtitleOrParty && (
                <p className="text-xs text-sky-900">
                  {selectedOption.subtitleOrParty}
                </p>
              )}
            </div>

            {errorMessage && (
              <div
                role="alert"
                className="mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
              >
                {errorMessage}
              </div>
            )}

            {statusStep && isSubmitting && (
              <div className="mt-4 rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-xs font-medium text-sky-900">
                {statusStep}
              </div>
            )}

            <form onSubmit={handleSignAndCast} className="mt-4 space-y-4">
              {!pendingToken && !activeCard && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-4">
                  <p className="text-xs font-semibold text-amber-950">
                    Virtual ID Card ({expectedCardNumber ?? "required"}) not
                    detected in browser storage.
                  </p>
                  <p className="mt-1 text-xs text-amber-900">
                    Import your <span className="font-mono">.eid</span> file to
                    sign with your ECDSA P-256 signing key:
                  </p>
                  <label className="mt-3 inline-block cursor-pointer rounded-lg bg-amber-700 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-amber-800">
                    Import .eid Card File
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
                  <div className="flex items-center justify-between">
                    <label
                      htmlFor="ballot-pin2"
                      className="block text-sm font-semibold text-slate-800"
                    >
                      Enter 5-Digit PIN2
                    </label>
                    <span className="font-mono text-xs text-emerald-700">
                      {activeCard.cardNumber} Ready ✓
                    </span>
                  </div>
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
                    placeholder="•••••"
                    required
                    disabled={isSubmitting || cardLocked}
                    className="mt-1.5 block w-full rounded-xl border border-slate-300 px-4 py-3 font-mono text-xl tracking-[0.45em] text-slate-900 outline-none transition focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20"
                  />
                  <p className="mt-1.5 text-xs text-slate-500">
                    Your browser blinds a random token before requesting a
                    signature from the Authority, then casts your RSA-OAEP
                    encrypted ballot directly to the Ballot Box with zero
                    cookies.
                  </p>
                </div>
              )}

              <div className="flex justify-end gap-3 pt-2">
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => {
                    setShowPin2Modal(false);
                    setPin2("");
                    setErrorMessage(null);
                  }}
                  className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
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
                  className="rounded-xl bg-emerald-700 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {isSubmitting
                    ? "Blind-Signing & Casting..."
                    : pendingToken
                      ? "Encrypt & Cast Ballot"
                      : "Sign with PIN2 & Cast"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </section>
  );
}
