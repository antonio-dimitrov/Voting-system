"use client";

import { useCallback, useEffect, useState } from "react";

interface OptionPreview {
  id: string;
  optionNumber: number;
  title: string;
  subtitleOrParty: string | null;
  isNoneOfAbove: boolean;
}

interface PublishedOptionResult extends OptionPreview {
  certifiedVoteCount: number;
  votePercent: number;
}

interface ElectionResultView {
  id: string;
  title: string;
  electionType: string;
  maxSelections: number;
  electionDate: string;
  startTime: string;
  endTime: string;
  status: "SETUP" | "ACTIVE" | "CLOSED" | "PUBLISHED";
  decreeNumber: string | null;
  publishedAt: string | null;
  turnout: {
    eligibleCount: number;
    votedCount: number;
    ballotBoxCount: number;
    turnoutPercent: number;
  };
  tally: {
    totalTalliedBallots: number;
    invalidBallotsCount: number;
    auditChainVerified: boolean;
    options: PublishedOptionResult[];
  } | null;
  optionsPreview: OptionPreview[];
}

interface ResultsApiResponse {
  serverTime: string;
  auditChain: {
    valid: boolean;
    totalEvents: number;
    latestRowHash: string | null;
    brokenAtId: string | null;
    reason: string | null;
  };
  elections: ElectionResultView[];
}

interface ReceiptVerificationResponse {
  found: boolean;
  receiptHash: string;
  castAtHour?: string;
  electionId?: string;
  electionTitle?: string;
  electionType?: string;
  electionStatus?: string;
  includedInOfficialTally?: boolean;
  publishedAt?: string | null;
  error?: string;
}

export function PublicResultsClient() {
  const [data, setData] = useState<ResultsApiResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Receipt verifier state
  const [receiptInput, setReceiptInput] = useState("");
  const [verifyingReceipt, setVerifyingReceipt] = useState(false);
  const [receiptResult, setReceiptResult] =
    useState<ReceiptVerificationResponse | null>(null);
  const [receiptError, setReceiptError] = useState<string | null>(null);

  // Per-election offline private-key tally state
  const [tallyingId, setTallyingId] = useState<string | null>(null);
  const [tallyErrorById, setTallyErrorById] = useState<Record<string, string>>(
    {}
  );
  const [tallySuccessById, setTallySuccessById] = useState<
    Record<string, string>
  >({});
  const [dragOverId, setDragOverId] = useState<string | null>(null);

  const fetchResults = useCallback(async (silent = false) => {
    if (!silent) {
      setLoading(true);
    }
    try {
      const res = await fetch("/api/results", {
        method: "GET",
        cache: "no-store",
      });
      if (!res.ok) {
        throw new Error("Unable to load public election results.");
      }
      const json = (await res.json()) as ResultsApiResponse;
      setData(json);
      setLoadError(null);
    } catch (err) {
      setLoadError(
        err instanceof Error ? err.message : "Failed to load results."
      );
    } finally {
      if (!silent) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void fetchResults(false);
    // Automatically refresh every 10 seconds so SETUP -> ACTIVE -> CLOSED transitions show live
    const interval = window.setInterval(() => {
      void fetchResults(true);
    }, 10_000);
    return () => window.clearInterval(interval);
  }, [fetchResults]);

  async function handleVerifyReceipt(e: React.FormEvent) {
    e.preventDefault();
    setReceiptError(null);
    setReceiptResult(null);

    const cleaned = receiptInput.trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(cleaned)) {
      setReceiptError(
        "Please enter a valid 64-character hexadecimal SHA-256 receipt hash."
      );
      return;
    }

    setVerifyingReceipt(true);
    try {
      const res = await fetch(
        `/api/results/verify-receipt?receiptHash=${encodeURIComponent(cleaned)}`,
        { cache: "no-store" }
      );
      const json = (await res.json()) as ReceiptVerificationResponse;
      if (!res.ok) {
        setReceiptError(json.error ?? "Receipt verification failed.");
        return;
      }
      setReceiptResult(json);
    } catch {
      setReceiptError("Network error while verifying receipt hash.");
    } finally {
      setVerifyingReceipt(false);
    }
  }

  async function handleUploadPrivateKeyFile(electionId: string, file: File) {
    setTallyErrorById((prev) => {
      const next = { ...prev };
      delete next[electionId];
      return next;
    });
    setTallySuccessById((prev) => {
      const next = { ...prev };
      delete next[electionId];
      return next;
    });
    setTallyingId(electionId);

    try {
      const formData = new FormData();
      formData.append("privateKey", file);

      const res = await fetch(`/api/elections/${electionId}/tally`, {
        method: "POST",
        body: formData,
      });

      const json = (await res.json()) as {
        published?: boolean;
        totalTalliedBallots?: number;
        auditChainRowsVerified?: number;
        error?: string;
      };

      if (!res.ok || !json.published) {
        throw new Error(
          json.error ?? "Offline private-key tally certification failed."
        );
      }

      setTallySuccessById((prev) => ({
        ...prev,
        [electionId]: `Certified & published ${json.totalTalliedBallots ?? 0} decrypted ballot(s); verified ${json.auditChainRowsVerified ?? 0} hash-chained audit events. Private key discarded.`,
      }));

      await fetchResults(true);
    } catch (err) {
      setTallyErrorById((prev) => ({
        ...prev,
        [electionId]:
          err instanceof Error
            ? err.message
            : "Error while decrypting and publishing tally.",
      }));
    } finally {
      setTallyingId(null);
    }
  }

  return (
    <div className="mt-8 space-y-8">
      {/* Global Audit-Chain Integrity Banner */}
      {data && (
        <section
          data-testid="audit-chain-banner"
          className={`flex flex-wrap items-center justify-between gap-4 rounded-2xl border p-5 ${
            data.auditChain.valid
              ? "border-emerald-200 bg-emerald-50/80"
              : "border-red-300 bg-red-50"
          }`}
        >
          <div className="flex items-start gap-3">
            <span
              className={`mt-0.5 inline-flex h-7 w-7 items-center justify-center rounded-full text-sm font-bold ${
                data.auditChain.valid
                  ? "bg-emerald-700 text-white"
                  : "bg-red-700 text-white"
              }`}
            >
              {data.auditChain.valid ? "✓" : "!"}
            </span>
            <div>
              <h2
                className={`text-sm font-bold uppercase tracking-wide ${
                  data.auditChain.valid ? "text-emerald-950" : "text-red-950"
                }`}
              >
                {data.auditChain.valid
                  ? "SHA-256 Audit Chain Verified & Intact"
                  : `Audit Chain Integrity Alert (Broken at Entry #${data.auditChain.brokenAtId ?? "?"})`}
              </h2>
              <p
                className={`mt-0.5 text-xs ${
                  data.auditChain.valid ? "text-emerald-800" : "text-red-800"
                }`}
              >
                {data.auditChain.totalEvents} append-only audit events verified
                {data.auditChain.latestRowHash
                  ? ` • Head Hash: ${data.auditChain.latestRowHash.slice(0, 16)}…`
                  : ""}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void fetchResults(false)}
            className="rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
          >
            Refresh Status
          </button>
        </section>
      )}

      {/* Receipt Inclusion Verifier Search Bar */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
        <h2 className="text-base font-bold text-slate-900">
          Verify Your Ballot Receipt Inclusion
        </h2>
        <p className="mt-1 text-xs text-slate-600">
          Enter your 64-character SHA-256{" "}
          <span className="font-mono font-semibold">receipt_hash</span> to
          confirm your anonymous encrypted ballot is recorded in the ballot box
          and included in the official tally. Your candidate choice is never
          revealed.
        </p>

        <form
          onSubmit={handleVerifyReceipt}
          className="mt-4 flex flex-col gap-3 sm:flex-row"
        >
          <input
            type="text"
            value={receiptInput}
            onChange={(e) => setReceiptInput(e.target.value)}
            placeholder="Paste 64-character hex receipt_hash..."
            aria-label="Receipt hash"
            className="flex-1 rounded-xl border border-slate-300 px-4 py-2.5 font-mono text-xs text-slate-900 outline-none focus:border-sky-600 focus:ring-2 focus:ring-sky-600/20"
          />
          <button
            type="submit"
            disabled={verifyingReceipt || receiptInput.trim().length === 0}
            className="rounded-xl bg-slate-900 px-5 py-2.5 text-xs font-semibold text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {verifyingReceipt ? "Verifying..." : "Verify Receipt"}
          </button>
        </form>

        {receiptError && (
          <div
            role="alert"
            className="mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800"
          >
            {receiptError}
          </div>
        )}

        {receiptResult && (
          <div
            data-testid="receipt-verification-result"
            className={`mt-4 rounded-xl border p-4 text-xs ${
              receiptResult.found
                ? "border-emerald-200 bg-emerald-50 text-emerald-950"
                : "border-amber-200 bg-amber-50 text-amber-950"
            }`}
          >
            {receiptResult.found ? (
              <div className="space-y-1">
                <p className="font-bold">
                  ✓ Receipt Found in Official Ballot Box
                </p>
                <p>
                  Election: <strong>{receiptResult.electionTitle}</strong> (
                  {receiptResult.electionType})
                </p>
                <p>
                  Status:{" "}
                  <span className="font-mono font-semibold">
                    {receiptResult.electionStatus}
                  </span>{" "}
                  •{" "}
                  {receiptResult.includedInOfficialTally
                    ? "Included in the certified PUBLISHED official tally."
                    : "Sealed in the encrypted ballot box awaiting close & offline tally."}
                </p>
                {receiptResult.castAtHour && (
                  <p className="text-emerald-800">
                    Hour-truncated ballot bucket:{" "}
                    <span className="font-mono">{receiptResult.castAtHour}</span>
                  </p>
                )}
              </div>
            ) : (
              <p className="font-semibold">
                No ballot with receipt hash{" "}
                <span className="font-mono">
                  {receiptResult.receiptHash.slice(0, 16)}…
                </span>{" "}
                was found in the ballot box.
              </p>
            )}
          </div>
        )}
      </section>

      {/* Elections List */}
      {loading && !data && (
        <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
          Synchronizing time-driven election lifecycles and verifying audit
          chain...
        </div>
      )}

      {loadError && (
        <div
          role="alert"
          className="rounded-2xl border border-red-200 bg-red-50 p-5 text-sm text-red-800"
        >
          {loadError}
        </div>
      )}

      {data && (
        <section className="space-y-6">
          {data.elections.map((election) => {
            const tallyError = tallyErrorById[election.id];
            const tallySuccess = tallySuccessById[election.id];
            const isTallying = tallyingId === election.id;
            const maxVotes =
              election.tally && election.tally.options.length > 0
                ? Math.max(
                    ...election.tally.options.map((o) => o.certifiedVoteCount)
                  )
                : 0;

            return (
              <article
                key={election.id}
                className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs"
              >
                <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-4">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${
                          election.status === "ACTIVE"
                            ? "bg-emerald-100 text-emerald-800"
                            : election.status === "CLOSED"
                              ? "bg-amber-100 text-amber-800"
                              : election.status === "PUBLISHED"
                                ? "bg-sky-100 text-sky-800"
                                : "bg-slate-100 text-slate-700"
                        }`}
                      >
                        {election.status}
                      </span>
                      <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-700">
                        {election.electionType}
                      </span>
                      {election.decreeNumber && (
                        <span className="font-mono text-xs text-slate-500">
                          Decree: {election.decreeNumber}
                        </span>
                      )}
                    </div>
                    <h3 className="mt-2 text-xl font-bold text-slate-900">
                      {election.title}
                    </h3>
                    <p className="mt-0.5 text-xs text-slate-500">
                      Voting Window:{" "}
                      {new Date(election.startTime).toLocaleString()} →{" "}
                      {new Date(election.endTime).toLocaleString()}
                    </p>
                  </div>

                  {election.status === "PUBLISHED" &&
                    election.tally?.auditChainVerified && (
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-100 px-3 py-1 text-xs font-bold text-emerald-900">
                        ✓ Certified &amp; Audit-Chain Verified
                      </span>
                    )}
                </div>

                {/* Live Aggregate Turnout Stats (Always Safe under Invariant #5) */}
                <div className="mt-5 grid gap-3 sm:grid-cols-3">
                  <div className="rounded-xl border border-slate-100 bg-slate-50 p-3.5">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                      Voter Turnout
                    </p>
                    <p className="mt-1 text-2xl font-bold text-slate-900">
                      {election.turnout.turnoutPercent.toFixed(1)}%
                    </p>
                    <p className="text-xs text-slate-500">
                      {election.turnout.votedCount} of{" "}
                      {election.turnout.eligibleCount} eligible citizens
                    </p>
                  </div>

                  <div className="rounded-xl border border-slate-100 bg-slate-50 p-3.5">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                      Encrypted Ballots Sealed
                    </p>
                    <p className="mt-1 text-2xl font-bold text-slate-900">
                      {election.turnout.ballotBoxCount}
                    </p>
                    <p className="text-xs text-slate-500">
                      Anonymous RSA-OAEP ciphertexts
                    </p>
                  </div>

                  <div className="rounded-xl border border-slate-100 bg-slate-50 p-3.5">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                      Tally Status
                    </p>
                    <p className="mt-1 text-sm font-bold text-slate-900">
                      {election.status === "PUBLISHED"
                        ? "Official Results Published"
                        : election.status === "CLOSED"
                          ? "Awaiting Offline CIK Key"
                          : election.status === "ACTIVE"
                            ? "Sealed — Voting In Progress"
                            : "Scheduled — Not Yet Open"}
                    </p>
                    <p className="mt-0.5 text-xs text-slate-500">
                      {election.publishedAt
                        ? `Certified ${new Date(election.publishedAt).toLocaleString()}`
                        : "Zero interim option leakage"}
                    </p>
                  </div>
                </div>

                {/* Turnout Progress Bar */}
                <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-slate-100">
                  <div
                    className="h-full rounded-full bg-emerald-600 transition-all"
                    style={{
                      width: `${Math.min(100, election.turnout.turnoutPercent)}%`,
                    }}
                  />
                </div>

                {/* SETUP / ACTIVE: Strictly hide option counts (Core Security Invariant #5) */}
                {(election.status === "SETUP" ||
                  election.status === "ACTIVE") && (
                  <div className="mt-5 rounded-xl border border-slate-200 bg-slate-50/80 p-4 text-xs text-slate-700">
                    <strong>Zero Interim Tally Leakage (Invariant #5):</strong>{" "}
                    Per-option vote totals remain cryptographically encrypted
                    under the offline election keypair and cannot be decrypted
                    until{" "}
                    <span className="font-mono font-semibold">
                      {new Date(election.endTime).toLocaleString()}
                    </span>
                    .
                  </div>
                )}

                {/* CLOSED: Upload Offline CIK Private Key (.pem) Dropzone */}
                {election.status === "CLOSED" && (
                  <div className="mt-5">
                    {tallyError && (
                      <div
                        role="alert"
                        className="mb-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800"
                      >
                        {tallyError}
                      </div>
                    )}

                    <div
                      onDragOver={(e) => {
                        e.preventDefault();
                        setDragOverId(election.id);
                      }}
                      onDragLeave={() => setDragOverId(null)}
                      onDrop={(e) => {
                        e.preventDefault();
                        setDragOverId(null);
                        const file = e.dataTransfer.files?.[0];
                        if (file) {
                          void handleUploadPrivateKeyFile(election.id, file);
                        }
                      }}
                      className={`rounded-xl border-2 border-dashed p-6 text-center transition ${
                        dragOverId === election.id
                          ? "border-amber-600 bg-amber-50"
                          : "border-amber-300 bg-amber-50/50"
                      }`}
                    >
                      <p className="text-sm font-bold text-amber-950">
                        Upload Offline CIK Private Key (.pem) to Certify &amp;
                        Publish
                      </p>
                      <p className="mt-1 text-xs text-amber-900">
                        Drop{" "}
                        <span className="font-mono font-semibold">
                          election_{election.id}_private.pem
                        </span>{" "}
                        here or choose the file. Ballots are decrypted strictly
                        in memory, the SHA-256 audit chain is verified, and the
                        private key is discarded immediately.
                      </p>
                      <label className="mt-4 inline-flex cursor-pointer items-center gap-2 rounded-xl bg-amber-700 px-5 py-2.5 text-xs font-semibold text-white transition hover:bg-amber-800">
                        {isTallying
                          ? "Decrypting Ballots & Verifying Audit Chain..."
                          : "Select Offline Private Key (.pem)"}
                        <input
                          type="file"
                          accept=".pem,application/x-pem-file,text/plain"
                          disabled={isTallying}
                          onChange={(e) => {
                            const file = e.target.files?.[0];
                            if (file) {
                              void handleUploadPrivateKeyFile(
                                election.id,
                                file
                              );
                            }
                            e.target.value = "";
                          }}
                          className="hidden"
                        />
                      </label>
                    </div>
                  </div>
                )}

                {tallySuccess && (
                  <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-medium text-emerald-900">
                    {tallySuccess}
                  </div>
                )}

                {/* PUBLISHED: Certified Option Vote Totals */}
                {election.status === "PUBLISHED" && election.tally && (
                  <div className="mt-6 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h4 className="text-sm font-bold uppercase tracking-wide text-slate-900">
                        Certified Final Results
                      </h4>
                      <span className="text-xs text-slate-500">
                        {election.tally.totalTalliedBallots} valid ballot
                        {election.tally.totalTalliedBallots === 1 ? "" : "s"}
                        {election.tally.invalidBallotsCount > 0
                          ? ` • ${election.tally.invalidBallotsCount} invalid`
                          : ""}
                      </span>
                    </div>

                    <div className="space-y-2.5">
                      {election.tally.options.map((opt) => {
                        const isLeader =
                          maxVotes > 0 && opt.certifiedVoteCount === maxVotes;
                        return (
                          <div
                            key={opt.id}
                            className={`rounded-xl border p-4 ${
                              isLeader
                                ? "border-emerald-300 bg-emerald-50/50"
                                : "border-slate-200 bg-white"
                            }`}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2.5">
                                <span className="inline-flex h-6 min-w-6 items-center justify-center rounded-md bg-slate-900 px-1.5 font-mono text-xs font-bold text-white">
                                  {opt.optionNumber}
                                </span>
                                <div>
                                  <span className="text-sm font-semibold text-slate-900">
                                    {opt.title}
                                  </span>
                                  {opt.subtitleOrParty && (
                                    <span className="ml-2 text-xs text-slate-500">
                                      ({opt.subtitleOrParty})
                                    </span>
                                  )}
                                </div>
                              </div>

                              <div className="text-right font-mono text-sm font-bold text-slate-900">
                                {opt.certifiedVoteCount}{" "}
                                <span className="text-xs font-normal text-slate-500">
                                  ({opt.votePercent.toFixed(1)}%)
                                </span>
                              </div>
                            </div>

                            <div className="mt-2.5 h-2 w-full overflow-hidden rounded-full bg-slate-100">
                              <div
                                className={`h-full rounded-full ${
                                  isLeader ? "bg-emerald-600" : "bg-sky-600"
                                }`}
                                style={{
                                  width: `${Math.min(100, opt.votePercent)}%`,
                                }}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </article>
            );
          })}
        </section>
      )}
    </div>
  );
}
