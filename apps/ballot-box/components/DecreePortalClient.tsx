"use client";

import { useState } from "react";
import Link from "next/link";

export interface ExistingDecreeElectionView {
  id: string;
  title: string;
  electionType: string;
  electionDate: string;
  startTime: string;
  endTime: string;
  status: string;
  decreeNumber: string | null;
  optionCount: number;
}

interface EditableOption {
  title: string;
  subtitleOrParty: string;
  isNoneOfAbove: boolean;
}

interface TrusteeShareDownload {
  electionId: string;
  trusteeIndex: number;
  shareHex: string;
  filename: string;
}

interface IngestedKeyResult {
  electionId: string;
  title: string;
  status: string;
  startTime: string;
  endTime: string;
  decreeNumber: string;
  eligibleCitizenCount: number;
  thresholdK: number;
  totalSharesN: number;
  trusteeShares: TrusteeShareDownload[];
}

function toDatetimeLocalValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function makeDefaultDecreeNumber(): string {
  const suffix = Math.floor(100000 + Math.random() * 900000);
  return `UKAZ-2026-${suffix}`;
}

function triggerShareDownload(share: TrusteeShareDownload): void {
  const jsonContent = JSON.stringify(
    {
      electionId: share.electionId,
      trusteeIndex: share.trusteeIndex,
      shareHex: share.shareHex,
    },
    null,
    2
  );
  const blob = new Blob([jsonContent], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = share.filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

interface DecreePortalClientProps {
  initialElections: ExistingDecreeElectionView[];
  testSignerEnabled: boolean;
}

export function DecreePortalClient({
  initialElections,
  testSignerEnabled,
}: DecreePortalClientProps) {
  const [activeTab, setActiveTab] = useState<"GENERATOR" | "RAW_JSON">(
    testSignerEnabled ? "GENERATOR" : "RAW_JSON"
  );
  const [elections, setElections] =
    useState<ExistingDecreeElectionView[]>(initialElections);

  // Generator state (default: starts 2 minutes from now, runs for 3 minutes)
  const [decreeNumber, setDecreeNumber] = useState<string>(() =>
    makeDefaultDecreeNumber()
  );
  const [issuingAuthority, setIssuingAuthority] = useState<
    "PRESIDENT_OF_BULGARIA" | "CENTRAL_ELECTORAL_COMMISSION_CIK"
  >("PRESIDENT_OF_BULGARIA");
  const [title, setTitle] = useState(
    "2026 National Referendum on Digital Public Services"
  );
  const [electionType, setElectionType] = useState<
    "PRESIDENTIAL" | "PARLIAMENTARY" | "REFERENDUM" | "LOCAL"
  >("REFERENDUM");
  const [maxSelections, setMaxSelections] = useState(1);
  const [electionDate, setElectionDate] = useState(() =>
    new Date().toISOString().slice(0, 10)
  );
  const [startLocal, setStartLocal] = useState(() =>
    toDatetimeLocalValue(new Date(Date.now() + 2 * 60 * 1000))
  );
  const [endLocal, setEndLocal] = useState(() =>
    toDatetimeLocalValue(new Date(Date.now() + 5 * 60 * 1000))
  );
  const [options, setOptions] = useState<EditableOption[]>([
    {
      title: "Yes — Support the Proposal",
      subtitleOrParty: "Да — Подкрепям предложението",
      isNoneOfAbove: false,
    },
    {
      title: "No — Reject the Proposal",
      subtitleOrParty: "Не — Не подкрепям предложението",
      isNoneOfAbove: false,
    },
    {
      title: "None of the Above",
      subtitleOrParty: "Не подкрепям никого",
      isNoneOfAbove: true,
    },
  ]);

  // Raw JSON envelope tab state
  const [rawEnvelopeJson, setRawEnvelopeJson] = useState("");

  // Feedback & one-time 3-of-5 Shamir trustee shares result
  const [ingestedKeyResult, setIngestedKeyResult] =
    useState<IngestedKeyResult | null>(null);
  const [downloadedTrusteeIndices, setDownloadedTrusteeIndices] = useState<
    Set<number>
  >(() => new Set());
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  function applySchedulePreset(startOffsetMinutes: number, durationMinutes: number) {
    const start = new Date(Date.now() + startOffsetMinutes * 60 * 1000);
    const end = new Date(start.getTime() + durationMinutes * 60 * 1000);
    setStartLocal(toDatetimeLocalValue(start));
    setEndLocal(toDatetimeLocalValue(end));
    setElectionDate(start.toISOString().slice(0, 10));
  }

  function buildPayloadFromGenerator() {
    const startIso = new Date(startLocal).toISOString();
    const endIso = new Date(endLocal).toISOString();

    return {
      decreeNumber: decreeNumber.trim(),
      issuingAuthority,
      issuedAt: new Date().toISOString(),
      title: title.trim(),
      electionType,
      maxSelections,
      electionDate,
      startTime: startIso,
      endTime: endIso,
      ballotOptions: options.map((opt, idx) => ({
        optionNumber: idx + 1,
        title: opt.title.trim(),
        subtitleOrParty: opt.subtitleOrParty.trim() || null,
        isNoneOfAbove: opt.isNoneOfAbove,
      })),
    };
  }

  async function ingestSignedEnvelope(envelope: unknown) {
    const res = await fetch("/api/decrees/ingest", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(envelope),
    });

    const data = (await res.json()) as {
      ingested?: boolean;
      election?: {
        id: string;
        title: string;
        electionType: string;
        electionDate: string;
        startTime: string;
        endTime: string;
        status: string;
        decreeNumber: string;
        eligibleCitizenCount: number;
        thresholdK?: number;
        totalSharesN?: number;
        ballotOptions: unknown[];
      };
      threshold?: { k: number; n: number };
      trusteeShares?: TrusteeShareDownload[];
      error?: string;
    };

    if (
      !res.ok ||
      !data.ingested ||
      !data.election ||
      !Array.isArray(data.trusteeShares) ||
      data.trusteeShares.length === 0
    ) {
      throw new Error(data.error ?? "Signed decree ingestion failed.");
    }

    setDownloadedTrusteeIndices(new Set());
    setIngestedKeyResult({
      electionId: data.election.id,
      title: data.election.title,
      status: data.election.status,
      startTime: data.election.startTime,
      endTime: data.election.endTime,
      decreeNumber: data.election.decreeNumber,
      eligibleCitizenCount: data.election.eligibleCitizenCount,
      thresholdK: data.threshold?.k ?? data.election.thresholdK ?? 3,
      totalSharesN:
        data.threshold?.n ??
        data.election.totalSharesN ??
        data.trusteeShares.length,
      trusteeShares: data.trusteeShares,
    });

    setElections((prev) => [
      {
        id: data.election!.id,
        title: data.election!.title,
        electionType: data.election!.electionType,
        electionDate: data.election!.electionDate,
        startTime: data.election!.startTime,
        endTime: data.election!.endTime,
        status: data.election!.status,
        decreeNumber: data.election!.decreeNumber,
        optionCount: data.election!.ballotOptions.length,
      },
      ...prev,
    ]);

    setDecreeNumber(makeDefaultDecreeNumber());
  }

  async function handleSignAndIssue(e: React.FormEvent) {
    e.preventDefault();
    setErrorMessage(null);
    setInfoMessage(null);
    setIsSubmitting(true);

    try {
      const payload = buildPayloadFromGenerator();
      const signRes = await fetch("/api/decrees/sign-test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ payload }),
      });

      const signedEnvelope = (await signRes.json()) as {
        error?: string;
        authorityKeyId?: string;
        payload?: unknown;
        signature?: string;
      };

      if (!signRes.ok || !signedEnvelope.signature) {
        throw new Error(
          signedEnvelope.error ?? "Unable to sign test decree payload."
        );
      }

      setRawEnvelopeJson(JSON.stringify(signedEnvelope, null, 2));
      await ingestSignedEnvelope(signedEnvelope);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to issue signed decree."
      );
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleSignAndPreviewOnly() {
    setErrorMessage(null);
    setInfoMessage(null);
    setIsSubmitting(true);

    try {
      const payload = buildPayloadFromGenerator();
      const signRes = await fetch("/api/decrees/sign-test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ payload }),
      });

      const signedEnvelope = (await signRes.json()) as {
        error?: string;
        signature?: string;
      };

      if (!signRes.ok || !signedEnvelope.signature) {
        throw new Error(
          signedEnvelope.error ?? "Unable to sign test decree payload."
        );
      }

      setRawEnvelopeJson(JSON.stringify(signedEnvelope, null, 2));
      setActiveTab("RAW_JSON");
      setInfoMessage(
        "Signed decree envelope generated. You can ingest it as-is or edit any field to test ECDSA tamper detection."
      );
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to sign test decree."
      );
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleIngestRawJson(e: React.FormEvent) {
    e.preventDefault();
    setErrorMessage(null);
    setInfoMessage(null);
    setIsSubmitting(true);

    try {
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawEnvelopeJson);
      } catch {
        throw new Error("Decree envelope is not valid JSON.");
      }

      await ingestSignedEnvelope(parsed);
      setInfoMessage("Signed decree verified and ingested successfully.");
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to ingest signed decree."
      );
    } finally {
      setIsSubmitting(false);
    }
  }

  function updateOption(index: number, patch: Partial<EditableOption>) {
    setOptions((prev) =>
      prev.map((opt, idx) => (idx === index ? { ...opt, ...patch } : opt))
    );
  }

  function addOption() {
    setOptions((prev) => [
      ...prev,
      { title: "", subtitleOrParty: "", isNoneOfAbove: false },
    ]);
  }

  function removeOption(index: number) {
    if (options.length <= 2) return;
    setOptions((prev) => prev.filter((_, idx) => idx !== index));
  }

  function handleDownloadSingleShare(share: TrusteeShareDownload) {
    triggerShareDownload(share);
    setDownloadedTrusteeIndices((prev) => {
      const next = new Set(prev);
      next.add(share.trusteeIndex);
      return next;
    });
  }

  function handleDownloadAllShares() {
    if (!ingestedKeyResult) return;
    ingestedKeyResult.trusteeShares.forEach((share, idx) => {
      window.setTimeout(() => {
        handleDownloadSingleShare(share);
      }, idx * 150);
    });
  }

  return (
    <div className="mt-8 space-y-8">
      {/* One-Time 3-of-5 Shamir Trustee Shares Distribution Banner */}
      {ingestedKeyResult && (
        <section
          data-testid="trustee-shares-banner"
          className="rounded-2xl border-2 border-amber-400 bg-amber-50 p-6 shadow-xs"
        >
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <p className="text-xs font-bold uppercase tracking-wider text-amber-800">
                Decree Verified &amp; Election Created — {ingestedKeyResult.thresholdK}-of-{ingestedKeyResult.totalSharesN} Shamir Trustee Shares Ready
              </p>
              <h2 className="mt-1 text-lg font-bold text-amber-950">
                {ingestedKeyResult.title}
              </h2>
              <p className="mt-1 text-xs text-amber-900">
                Decree{" "}
                <span className="font-mono font-semibold">
                  {ingestedKeyResult.decreeNumber}
                </span>{" "}
                • Initial Status:{" "}
                <span className="font-mono font-semibold">
                  {ingestedKeyResult.status}
                </span>{" "}
                • Eligible Roll Synced:{" "}
                <strong>{ingestedKeyResult.eligibleCitizenCount}</strong>{" "}
                citizens • Threshold:{" "}
                <strong>
                  {ingestedKeyResult.thresholdK} of {ingestedKeyResult.totalSharesN} trustees required
                </strong>{" "}
                • Downloaded:{" "}
                <strong>
                  {downloadedTrusteeIndices.size} / {ingestedKeyResult.totalSharesN}
                </strong>
              </p>
            </div>
            <button
              type="button"
              onClick={handleDownloadAllShares}
              className="rounded-xl bg-amber-800 px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-amber-900"
            >
              Download All {ingestedKeyResult.totalSharesN} Trustee Shares
            </button>
          </div>

          <div className="mt-4 grid gap-3 sm:grid-cols-5">
            {ingestedKeyResult.trusteeShares.map((share) => {
              const isDownloaded = downloadedTrusteeIndices.has(
                share.trusteeIndex
              );
              return (
                <div
                  key={share.trusteeIndex}
                  className={`flex flex-col justify-between rounded-xl border p-3 ${
                    isDownloaded
                      ? "border-emerald-300 bg-emerald-50/80"
                      : "border-amber-300 bg-white"
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-xs font-bold text-slate-900">
                        Trustee #{share.trusteeIndex}
                      </span>
                      {isDownloaded && (
                        <span className="rounded-full bg-emerald-200 px-1.5 py-0.5 text-[10px] font-bold text-emerald-900">
                          Downloaded ✓
                        </span>
                      )}
                    </div>
                    <p
                      className="mt-1 truncate font-mono text-[10px] text-slate-600"
                      title={share.filename}
                    >
                      {share.filename}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDownloadSingleShare(share)}
                    className={`mt-3 w-full rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition ${
                      isDownloaded
                        ? "border border-emerald-400 bg-white text-emerald-900 hover:bg-emerald-100"
                        : "bg-amber-700 text-white hover:bg-amber-800"
                    }`}
                  >
                    {isDownloaded ? "Download Again" : "Download .share"}
                  </button>
                </div>
              );
            })}
          </div>

          <p className="mt-4 text-xs leading-relaxed text-amber-950">
            <strong>Critical Threshold Custody Notice:</strong> The election
            RSA-2048 private key was encrypted at rest with a random 256-bit
            AES-GCM key, and that AES key was split into{" "}
            {ingestedKeyResult.totalSharesN} Shamir shares. The server has
            permanently discarded the raw AES key and raw RSA private key from
            memory. Distribute each <span className="font-mono">.share</span>{" "}
            file to a separate trustee. Any{" "}
            <strong>{ingestedKeyResult.thresholdK}</strong> trustees must
            upload their shares on the{" "}
            <Link href="/results" className="font-bold underline">
              Public Results Board
            </Link>{" "}
            after{" "}
            <span className="font-mono">
              {new Date(ingestedKeyResult.endTime).toLocaleString()}
            </span>{" "}
            to unlock the key in RAM and certify the official tally.
          </p>
        </section>
      )}

      {/* Mode Tabs */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 pb-4">
          {testSignerEnabled && (
            <button
              type="button"
              onClick={() => setActiveTab("GENERATOR")}
              className={`rounded-lg px-4 py-2 text-xs font-semibold transition ${
                activeTab === "GENERATOR"
                  ? "bg-amber-700 text-white"
                  : "bg-slate-100 text-slate-700 hover:bg-slate-200"
              }`}
            >
              Sign &amp; Issue Test Decree (Local Testing)
            </button>
          )}
          <button
            type="button"
            onClick={() => setActiveTab("RAW_JSON")}
            className={`rounded-lg px-4 py-2 text-xs font-semibold transition ${
              activeTab === "RAW_JSON"
                ? "bg-amber-700 text-white"
                : "bg-slate-100 text-slate-700 hover:bg-slate-200"
            }`}
          >
            Ingest Signed Decree Envelope (JSON)
          </button>
        </div>

        {errorMessage && (
          <div
            role="alert"
            className="mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
          >
            {errorMessage}
          </div>
        )}

        {infoMessage && (
          <div className="mt-4 rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-900">
            {infoMessage}
          </div>
        )}

        {activeTab === "GENERATOR" && testSignerEnabled && (
          <form onSubmit={handleSignAndIssue} className="mt-6 space-y-5">
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="decree-number"
                  className="block text-xs font-semibold text-slate-800"
                >
                  Official Decree Number
                </label>
                <input
                  id="decree-number"
                  type="text"
                  value={decreeNumber}
                  onChange={(e) => setDecreeNumber(e.target.value)}
                  required
                  className="mt-1 block w-full rounded-xl border border-slate-300 px-3.5 py-2.5 font-mono text-sm text-slate-900 outline-none focus:border-amber-600 focus:ring-2 focus:ring-amber-600/20"
                />
              </div>

              <div>
                <label
                  htmlFor="issuing-authority"
                  className="block text-xs font-semibold text-slate-800"
                >
                  Issuing Authority
                </label>
                <select
                  id="issuing-authority"
                  value={issuingAuthority}
                  onChange={(e) =>
                    setIssuingAuthority(
                      e.target.value as
                        | "PRESIDENT_OF_BULGARIA"
                        | "CENTRAL_ELECTORAL_COMMISSION_CIK"
                    )
                  }
                  className="mt-1 block w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 outline-none focus:border-amber-600 focus:ring-2 focus:ring-amber-600/20"
                >
                  <option value="PRESIDENT_OF_BULGARIA">
                    President of the Republic of Bulgaria
                  </option>
                  <option value="CENTRAL_ELECTORAL_COMMISSION_CIK">
                    Central Electoral Commission (CIK)
                  </option>
                </select>
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-3">
              <div className="sm:col-span-2">
                <label
                  htmlFor="election-title"
                  className="block text-xs font-semibold text-slate-800"
                >
                  Election Title
                </label>
                <input
                  id="election-title"
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  required
                  className="mt-1 block w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 outline-none focus:border-amber-600 focus:ring-2 focus:ring-amber-600/20"
                />
              </div>

              <div>
                <label
                  htmlFor="election-type"
                  className="block text-xs font-semibold text-slate-800"
                >
                  Election Type
                </label>
                <select
                  id="election-type"
                  value={electionType}
                  onChange={(e) =>
                    setElectionType(
                      e.target.value as
                        | "PRESIDENTIAL"
                        | "PARLIAMENTARY"
                        | "REFERENDUM"
                        | "LOCAL"
                    )
                  }
                  className="mt-1 block w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 outline-none focus:border-amber-600 focus:ring-2 focus:ring-amber-600/20"
                >
                  <option value="PRESIDENTIAL">PRESIDENTIAL</option>
                  <option value="PARLIAMENTARY">PARLIAMENTARY</option>
                  <option value="REFERENDUM">REFERENDUM</option>
                  <option value="LOCAL">LOCAL</option>
                </select>
              </div>
            </div>

            {/* Quick Schedule Presets */}
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
              <p className="text-xs font-semibold text-slate-800">
                Quick Time-Driven Schedule Presets (Local Testing)
              </p>
              <div className="mt-2.5 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => applySchedulePreset(2, 3)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
                >
                  Starts in 2 min (3 min window)
                </button>
                <button
                  type="button"
                  onClick={() => applySchedulePreset(1, 2)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
                >
                  Starts in 1 min (2 min window)
                </button>
                <button
                  type="button"
                  onClick={() => applySchedulePreset(0, 3)}
                  className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100"
                >
                  Starts Now (3 min window)
                </button>
                <button
                  type="button"
                  onClick={() => applySchedulePreset(0, 10)}
                  className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100"
                >
                  Starts Now (10 min window)
                </button>
              </div>

              <div className="mt-4 grid gap-4 sm:grid-cols-3">
                <div>
                  <label
                    htmlFor="start-time"
                    className="block text-xs font-semibold text-slate-700"
                  >
                    Voting Opens (start_time)
                  </label>
                  <input
                    id="start-time"
                    type="datetime-local"
                    value={startLocal}
                    onChange={(e) => setStartLocal(e.target.value)}
                    required
                    className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
                  />
                </div>
                <div>
                  <label
                    htmlFor="end-time"
                    className="block text-xs font-semibold text-slate-700"
                  >
                    Voting Closes (end_time)
                  </label>
                  <input
                    id="end-time"
                    type="datetime-local"
                    value={endLocal}
                    onChange={(e) => setEndLocal(e.target.value)}
                    required
                    className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
                  />
                </div>
                <div>
                  <label
                    htmlFor="election-date"
                    className="block text-xs font-semibold text-slate-700"
                  >
                    Election Date (18+ Age Check)
                  </label>
                  <input
                    id="election-date"
                    type="date"
                    value={electionDate}
                    onChange={(e) => setElectionDate(e.target.value)}
                    required
                    className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
                  />
                </div>
              </div>
            </div>

            {/* Ballot Options Builder */}
            <div>
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-700">
                  Ballot Options ({options.length})
                </h3>
                <div className="flex items-center gap-3">
                  <label className="flex items-center gap-1.5 text-xs text-slate-600">
                    Max selections:
                    <input
                      type="number"
                      min={1}
                      max={5}
                      value={maxSelections}
                      onChange={(e) =>
                        setMaxSelections(Math.max(1, Number(e.target.value) || 1))
                      }
                      className="w-14 rounded-md border border-slate-300 px-2 py-1 text-center text-xs"
                    />
                  </label>
                  <button
                    type="button"
                    onClick={addOption}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    + Add Option
                  </button>
                </div>
              </div>

              <div className="mt-3 space-y-2.5">
                {options.map((opt, idx) => (
                  <div
                    key={idx}
                    className="grid gap-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3 sm:grid-cols-12 sm:items-center"
                  >
                    <div className="font-mono text-xs font-bold text-slate-700 sm:col-span-1">
                      #{idx + 1}
                    </div>
                    <input
                      type="text"
                      placeholder="Candidate / Party / Choice Title"
                      value={opt.title}
                      onChange={(e) =>
                        updateOption(idx, { title: e.target.value })
                      }
                      required
                      className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 sm:col-span-4"
                    />
                    <input
                      type="text"
                      placeholder="Party / Subtitle (optional)"
                      value={opt.subtitleOrParty}
                      onChange={(e) =>
                        updateOption(idx, { subtitleOrParty: e.target.value })
                      }
                      className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 sm:col-span-4"
                    />
                    <label className="flex items-center gap-1.5 text-[11px] font-medium text-slate-600 sm:col-span-2">
                      <input
                        type="checkbox"
                        checked={opt.isNoneOfAbove}
                        onChange={(e) =>
                          updateOption(idx, { isNoneOfAbove: e.target.checked })
                        }
                      />
                      None of Above
                    </label>
                    <div className="text-right sm:col-span-1">
                      <button
                        type="button"
                        disabled={options.length <= 2}
                        onClick={() => removeOption(idx)}
                        className="text-xs font-semibold text-red-600 hover:text-red-800 disabled:opacity-30"
                      >
                        ✕
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap gap-3 pt-2">
              <button
                type="submit"
                disabled={isSubmitting}
                className="flex-1 rounded-xl bg-amber-700 px-5 py-3 text-sm font-semibold text-white transition hover:bg-amber-800 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {isSubmitting
                  ? "Signing, Generating RSA Keypair & Splitting 3-of-5 Shares..."
                  : "Sign & Issue Test Decree (Generate 3-of-5 Trustee Shares)"}
              </button>
              <button
                type="button"
                disabled={isSubmitting}
                onClick={handleSignAndPreviewOnly}
                className="rounded-xl border border-slate-300 bg-white px-4 py-3 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
              >
                Sign &amp; Inspect JSON
              </button>
            </div>
          </form>
        )}

        {activeTab === "RAW_JSON" && (
          <form onSubmit={handleIngestRawJson} className="mt-6 space-y-4">
            <div>
              <label
                htmlFor="raw-decree-json"
                className="block text-xs font-semibold text-slate-800"
              >
                Signed Presidential / CIK Decree Envelope (JSON)
              </label>
              <textarea
                id="raw-decree-json"
                rows={14}
                value={rawEnvelopeJson}
                onChange={(e) => setRawEnvelopeJson(e.target.value)}
                placeholder='{"authorityKeyId":"...","payload":{...},"signature":"..."}'
                required
                className="mt-1.5 block w-full rounded-xl border border-slate-300 bg-slate-950 p-4 font-mono text-xs text-emerald-300 outline-none focus:border-amber-600"
              />
              <p className="mt-1.5 text-xs text-slate-500">
                The server verifies the ECDSA P-256 signature over the canonical
                decree JSON. Modifying even a single character in{" "}
                <span className="font-mono">payload</span> will fail signature
                verification.
              </p>
            </div>
            <button
              type="submit"
              disabled={isSubmitting || rawEnvelopeJson.trim().length === 0}
              className="w-full rounded-xl bg-amber-700 px-5 py-3 text-sm font-semibold text-white transition hover:bg-amber-800 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isSubmitting
                ? "Verifying Authority Signature..."
                : "Verify Signature & Ingest Decree"}
            </button>
          </form>
        )}
      </section>

      {/* Ingested / Scheduled Elections Overview */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-bold text-slate-900">
            Active &amp; Scheduled Elections (Time-Driven Lifecycle)
          </h2>
          <Link
            href="/results"
            className="text-xs font-semibold text-sky-700 hover:underline"
          >
            View Turnout &amp; Tally on /results →
          </Link>
        </div>

        <div className="mt-4 divide-y divide-slate-100">
          {elections.map((election) => (
            <div
              key={election.id}
              className="flex flex-wrap items-center justify-between gap-3 py-3.5"
            >
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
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
                  <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600">
                    {election.electionType}
                  </span>
                  {election.decreeNumber && (
                    <span className="font-mono text-[11px] text-slate-500">
                      {election.decreeNumber}
                    </span>
                  )}
                </div>
                <p className="mt-1 text-sm font-semibold text-slate-900">
                  {election.title}
                </p>
                <p className="mt-0.5 text-xs text-slate-500">
                  Window: {new Date(election.startTime).toLocaleString()} →{" "}
                  {new Date(election.endTime).toLocaleString()} •{" "}
                  {election.optionCount} options
                </p>
              </div>
              <Link
                href="/results"
                className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
              >
                Inspect Status
              </Link>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
