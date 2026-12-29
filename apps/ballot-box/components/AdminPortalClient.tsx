"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

export interface AdminElectionSummary {
  id: string;
  title: string;
  electionType: string;
  startTime: string;
  endTime: string;
  status: "SETUP" | "ACTIVE" | "CLOSED" | "PUBLISHED";
  thresholdK: number;
  totalSharesN: number;
}

interface CandidateRow {
  id: string;
  title: string;
  subtitleOrParty: string;
}

interface TrusteeShareDownload {
  electionId: string;
  trusteeIndex: number;
  shareHex: string;
  filename: string;
}

interface CreatedVoteShares {
  electionId: string;
  title: string;
  thresholdK: number;
  totalSharesN: number;
  trusteeShares: TrusteeShareDownload[];
}

interface LoadedTrusteeShare {
  filename: string;
  electionId: string;
  trusteeIndex: number;
  shareHex: string;
}

const VOTE_TYPE_OPTIONS = [
  { value: "PRESIDENTIAL", label: "Presidential" },
  { value: "PARLIAMENTARY", label: "Parliamentary" },
  { value: "REFERENDUM", label: "Referendum" },
  { value: "LOCAL", label: "Local" },
] as const;

const VOTE_TYPE_LABELS: Record<string, string> = {
  PRESIDENTIAL: "Presidential",
  PARLIAMENTARY: "Parliamentary",
  REFERENDUM: "Referendum",
  LOCAL: "Local",
};

const STATUS_LABELS: Record<string, string> = {
  SETUP: "Scheduled",
  ACTIVE: "Open",
  CLOSED: "Awaiting Tally",
  PUBLISHED: "Published",
};

function toDatetimeLocalValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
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

let rowCounter = 3;
function createRow(title = "", subtitleOrParty = ""): CandidateRow {
  rowCounter += 1;
  return { id: `row-${rowCounter}`, title, subtitleOrParty };
}

interface AdminPortalClientProps {
  initialElections: AdminElectionSummary[];
}

export function AdminPortalClient({
  initialElections,
}: AdminPortalClientProps) {
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<"CREATE" | "TALLY">("CREATE");
  const [elections, setElections] =
    useState<AdminElectionSummary[]>(initialElections);

  // Create & Publish Vote form state
  const [electionType, setElectionType] = useState<
    "PRESIDENTIAL" | "PARLIAMENTARY" | "REFERENDUM" | "LOCAL"
  >("PRESIDENTIAL");
  const [title, setTitle] = useState("");
  const [startLocal, setStartLocal] = useState(() =>
    toDatetimeLocalValue(new Date())
  );
  const [endLocal, setEndLocal] = useState(() =>
    toDatetimeLocalValue(new Date(Date.now() + 60 * 60 * 1000))
  );
  const [candidates, setCandidates] = useState<CandidateRow[]>([
    { id: "row-1", title: "", subtitleOrParty: "" },
    { id: "row-2", title: "", subtitleOrParty: "" },
  ]);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [isPublishing, setIsPublishing] = useState(false);

  // Newly created vote shares
  const [newShares, setNewShares] = useState<CreatedVoteShares | null>(null);
  const [downloadedIndices, setDownloadedIndices] = useState<Set<number>>(
    () => new Set()
  );

  // Tally Unlock dropzone state
  const [loadedSharesById, setLoadedSharesById] = useState<
    Record<string, LoadedTrusteeShare[]>
  >({});
  const [tallyingId, setTallyingId] = useState<string | null>(null);
  const [tallyErrorById, setTallyErrorById] = useState<Record<string, string>>(
    {}
  );
  const [tallySuccessById, setTallySuccessById] = useState<
    Record<string, string>
  >({});
  const [dragOverId, setDragOverId] = useState<string | null>(null);

  const [isSigningOut, setIsSigningOut] = useState(false);

  const refreshElections = useCallback(async () => {
    try {
      const res = await fetch("/api/results", {
        method: "GET",
        cache: "no-store",
      });
      if (!res.ok) return;
      const json = (await res.json()) as {
        elections?: AdminElectionSummary[];
      };
      if (Array.isArray(json.elections)) {
        setElections(
          json.elections.map((e) => ({
            id: e.id,
            title: e.title,
            electionType: e.electionType,
            startTime: e.startTime,
            endTime: e.endTime,
            status: e.status,
            thresholdK: e.thresholdK,
            totalSharesN: e.totalSharesN,
          }))
        );
      }
    } catch {
      // Ignore silent refresh failures
    }
  }, []);

  useEffect(() => {
    const interval = window.setInterval(() => {
      void refreshElections();
    }, 10_000);
    return () => window.clearInterval(interval);
  }, [refreshElections]);

  async function handleSignOut() {
    setIsSigningOut(true);
    try {
      await fetch("/api/admin/logout", {
        method: "POST",
        credentials: "same-origin",
      });
      router.refresh();
    } finally {
      setIsSigningOut(false);
    }
  }

  function updateCandidate(
    id: string,
    patch: Partial<Pick<CandidateRow, "title" | "subtitleOrParty">>
  ) {
    setCandidates((prev) =>
      prev.map((row) => (row.id === id ? { ...row, ...patch } : row))
    );
  }

  function addCandidateRow() {
    setCandidates((prev) => [...prev, createRow()]);
  }

  function removeCandidateRow(id: string) {
    if (candidates.length <= 1) return;
    setCandidates((prev) => prev.filter((row) => row.id !== id));
  }

  async function handlePublishVote(e: React.FormEvent) {
    e.preventDefault();
    setPublishError(null);

    const nonEmptyCandidates = candidates
      .map((c) => ({
        title: c.title.trim(),
        subtitleOrParty: c.subtitleOrParty.trim() || null,
      }))
      .filter((c) => c.title.length > 0);

    if (nonEmptyCandidates.length < 1) {
      setPublishError("Add at least one candidate or option.");
      return;
    }

    const startDate = new Date(startLocal);
    const endDate = new Date(endLocal);
    if (
      Number.isNaN(startDate.getTime()) ||
      Number.isNaN(endDate.getTime()) ||
      endDate.getTime() <= startDate.getTime()
    ) {
      setPublishError("End date and time must be after the start time.");
      return;
    }

    setIsPublishing(true);
    try {
      const res = await fetch("/api/admin/publish-vote", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          electionType,
          title: title.trim(),
          startTime: startDate.toISOString(),
          endTime: endDate.toISOString(),
          candidates: nonEmptyCandidates,
        }),
      });

      const data = (await res.json()) as {
        published?: boolean;
        election?: AdminElectionSummary;
        threshold?: { k: number; n: number };
        trusteeShares?: TrusteeShareDownload[];
        error?: string;
      };

      if (res.status === 401) {
        router.refresh();
        return;
      }

      if (
        !res.ok ||
        !data.published ||
        !data.election ||
        !Array.isArray(data.trusteeShares)
      ) {
        setPublishError(data.error ?? "Unable to publish vote.");
        return;
      }

      setDownloadedIndices(new Set());
      setNewShares({
        electionId: data.election.id,
        title: data.election.title,
        thresholdK: data.threshold?.k ?? data.election.thresholdK,
        totalSharesN: data.threshold?.n ?? data.election.totalSharesN,
        trusteeShares: data.trusteeShares,
      });
      setElections((prev) => [data.election!, ...prev]);
      setTitle("");
      setCandidates([createRow(), createRow()]);
      setActiveTab("TALLY");
    } catch {
      setPublishError("Unable to reach the server. Try again.");
    } finally {
      setIsPublishing(false);
    }
  }

  function handleDownloadShare(share: TrusteeShareDownload) {
    triggerShareDownload(share);
    setDownloadedIndices((prev) => {
      const next = new Set(prev);
      next.add(share.trusteeIndex);
      return next;
    });
  }

  function handleDownloadAllShares() {
    if (!newShares) return;
    newShares.trusteeShares.forEach((share, idx) => {
      window.setTimeout(() => {
        handleDownloadShare(share);
      }, idx * 150);
    });
  }

  async function submitSharesForTally(
    election: AdminElectionSummary,
    shares: LoadedTrusteeShare[]
  ) {
    setTallyErrorById((prev) => {
      const next = { ...prev };
      delete next[election.id];
      return next;
    });
    setTallySuccessById((prev) => {
      const next = { ...prev };
      delete next[election.id];
      return next;
    });
    setTallyingId(election.id);

    try {
      const res = await fetch(`/api/elections/${election.id}/tally`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          shares: shares.map((s) => ({
            electionId: s.electionId,
            trusteeIndex: s.trusteeIndex,
            shareHex: s.shareHex,
          })),
        }),
      });

      const json = (await res.json()) as {
        published?: boolean;
        totalTalliedBallots?: number;
        error?: string;
      };

      if (!res.ok || !json.published) {
        throw new Error(json.error ?? "Invalid or mismatched share files.");
      }

      setLoadedSharesById((prev) => {
        const next = { ...prev };
        delete next[election.id];
        return next;
      });
      setTallySuccessById((prev) => ({
        ...prev,
        [election.id]: `Published results (${json.totalTalliedBallots ?? 0} valid votes).`,
      }));
      await refreshElections();
    } catch (err) {
      setTallyErrorById((prev) => ({
        ...prev,
        [election.id]:
          err instanceof Error ? err.message : "Unable to unlock tally.",
      }));
    } finally {
      setTallyingId(null);
    }
  }

  async function handleAddShareFiles(
    election: AdminElectionSummary,
    fileList: FileList | File[]
  ) {
    const files = Array.from(fileList);
    if (files.length === 0) return;

    setTallyErrorById((prev) => {
      const next = { ...prev };
      delete next[election.id];
      return next;
    });

    const existing = loadedSharesById[election.id] ?? [];
    const byIndex = new Map<number, LoadedTrusteeShare>();
    for (const share of existing) {
      byIndex.set(share.trusteeIndex, share);
    }

    const errors: string[] = [];

    for (const file of files) {
      try {
        const text = await file.text();
        const parsed = JSON.parse(text) as {
          electionId?: unknown;
          trusteeIndex?: unknown;
          shareHex?: unknown;
        };

        const shareElectionId =
          typeof parsed.electionId === "string" ? parsed.electionId.trim() : "";
        const trusteeIndex =
          typeof parsed.trusteeIndex === "number"
            ? parsed.trusteeIndex
            : Number(parsed.trusteeIndex);
        const shareHex =
          typeof parsed.shareHex === "string"
            ? parsed.shareHex.trim().toLowerCase()
            : "";

        if (
          !shareElectionId ||
          !Number.isInteger(trusteeIndex) ||
          trusteeIndex < 1 ||
          trusteeIndex > election.totalSharesN ||
          !shareHex ||
          shareHex.length % 2 !== 0 ||
          !/^[0-9a-f]+$/.test(shareHex)
        ) {
          errors.push(`${file.name}: invalid .share format.`);
          continue;
        }

        if (shareElectionId !== election.id) {
          errors.push(`${file.name}: belongs to a different vote.`);
          continue;
        }

        byIndex.set(trusteeIndex, {
          filename: file.name,
          electionId: shareElectionId,
          trusteeIndex,
          shareHex,
        });
      } catch {
        errors.push(`${file.name}: could not read file.`);
      }
    }

    const nextShares = Array.from(byIndex.values()).sort(
      (a, b) => a.trusteeIndex - b.trusteeIndex
    );

    setLoadedSharesById((prev) => ({
      ...prev,
      [election.id]: nextShares,
    }));

    if (errors.length > 0) {
      setTallyErrorById((prev) => ({
        ...prev,
        [election.id]: errors.join(" "),
      }));
      return;
    }

    if (nextShares.length >= election.thresholdK) {
      await submitSharesForTally(election, nextShares);
    }
  }

  function handleRemoveShare(electionId: string, trusteeIndex: number) {
    setLoadedSharesById((prev) => ({
      ...prev,
      [electionId]: (prev[electionId] ?? []).filter(
        (s) => s.trusteeIndex !== trusteeIndex
      ),
    }));
  }

  const closedElections = elections.filter((e) => e.status === "CLOSED");

  return (
    <div className="min-h-screen">
      <header className="border-b border-[#E2E7EE] bg-white">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-4 px-6 py-4">
          <h1 className="text-base font-semibold text-[#111827]">
            Admin Portal
          </h1>
          <nav className="flex items-center gap-4">
            <Link
              href="/results"
              className="text-sm font-medium text-[#5B6472] transition hover:text-[#1D3E6A]"
            >
              Public Results
            </Link>
            <button
              type="button"
              onClick={handleSignOut}
              disabled={isSigningOut}
              className="text-sm font-medium text-[#5B6472] transition hover:text-[#111827] disabled:opacity-60"
            >
              {isSigningOut ? "Signing out..." : "Sign Out"}
            </button>
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-3xl px-6 py-10">
        {/* Tabs */}
        <div
          role="tablist"
          aria-label="Admin sections"
          className="inline-flex rounded-xl border border-[#E2E7EE] bg-white p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "CREATE"}
            onClick={() => setActiveTab("CREATE")}
            className={`rounded-lg px-4 py-2 text-sm font-medium transition ${
              activeTab === "CREATE"
                ? "bg-[#1D3E6A] text-white"
                : "text-[#5B6472] hover:text-[#111827]"
            }`}
          >
            Create &amp; Publish Vote
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "TALLY"}
            onClick={() => setActiveTab("TALLY")}
            className={`flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition ${
              activeTab === "TALLY"
                ? "bg-[#1D3E6A] text-white"
                : "text-[#5B6472] hover:text-[#111827]"
            }`}
          >
            Tally Unlock
            {(closedElections.length > 0 || newShares) && (
              <span
                className={`inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-xs font-medium ${
                  activeTab === "TALLY"
                    ? "bg-white/20 text-white"
                    : "bg-[#EDF2F8] text-[#1D3E6A]"
                }`}
              >
                {closedElections.length + (newShares ? 1 : 0)}
              </span>
            )}
          </button>
        </div>

        {/* Tab 1: Create & Publish Vote */}
        {activeTab === "CREATE" && (
          <section className="mt-6 rounded-2xl border border-[#E2E7EE] bg-white p-6 sm:p-8">
            <h2 className="text-xl font-semibold text-[#111827]">
              Create &amp; Publish Vote
            </h2>

            {publishError && (
              <div
                role="alert"
                className="mt-5 rounded-lg border border-[#F5C6C2] bg-[#FEF3F2] px-4 py-3 text-sm text-[#B42318]"
              >
                {publishError}
              </div>
            )}

            <form onSubmit={handlePublishVote} className="mt-6 space-y-6">
              {/* 1. Vote Type + Title */}
              <div className="grid gap-4 sm:grid-cols-3">
                <div>
                  <label
                    htmlFor="vote-type"
                    className="block text-sm font-medium text-[#111827]"
                  >
                    Vote Type
                  </label>
                  <select
                    id="vote-type"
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
                    className="mt-1.5 block w-full rounded-lg border border-[#E2E7EE] bg-white px-3.5 py-2.5 text-sm text-[#111827] outline-none transition focus:border-[#1D3E6A] focus:ring-2 focus:ring-[#1D3E6A]/15"
                  >
                    {VOTE_TYPE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="sm:col-span-2">
                  <label
                    htmlFor="vote-title"
                    className="block text-sm font-medium text-[#111827]"
                  >
                    Title
                  </label>
                  <input
                    id="vote-title"
                    type="text"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="e.g. 2026 Presidential Election"
                    required
                    minLength={5}
                    className="mt-1.5 block w-full rounded-lg border border-[#E2E7EE] bg-white px-3.5 py-2.5 text-sm text-[#111827] outline-none transition placeholder:text-[#9CA3AF] focus:border-[#1D3E6A] focus:ring-2 focus:ring-[#1D3E6A]/15"
                  />
                </div>
              </div>

              {/* 2. Date & Time */}
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="vote-start"
                    className="block text-sm font-medium text-[#111827]"
                  >
                    Start Date &amp; Time
                  </label>
                  <input
                    id="vote-start"
                    type="datetime-local"
                    value={startLocal}
                    onChange={(e) => setStartLocal(e.target.value)}
                    required
                    className="mt-1.5 block w-full rounded-lg border border-[#E2E7EE] bg-white px-3.5 py-2.5 text-sm text-[#111827] outline-none transition focus:border-[#1D3E6A] focus:ring-2 focus:ring-[#1D3E6A]/15"
                  />
                </div>
                <div>
                  <label
                    htmlFor="vote-end"
                    className="block text-sm font-medium text-[#111827]"
                  >
                    End Date &amp; Time
                  </label>
                  <input
                    id="vote-end"
                    type="datetime-local"
                    value={endLocal}
                    onChange={(e) => setEndLocal(e.target.value)}
                    required
                    className="mt-1.5 block w-full rounded-lg border border-[#E2E7EE] bg-white px-3.5 py-2.5 text-sm text-[#111827] outline-none transition focus:border-[#1D3E6A] focus:ring-2 focus:ring-[#1D3E6A]/15"
                  />
                </div>
              </div>

              {/* 3. Candidates / Options */}
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium text-[#111827]">
                    Candidates / Options
                  </span>
                  <button
                    type="button"
                    onClick={addCandidateRow}
                    className="rounded-lg border border-[#E2E7EE] bg-white px-3 py-1.5 text-xs font-medium text-[#1D3E6A] transition hover:bg-[#EDF2F8] hover:border-[#C7D6EA]"
                  >
                    Add Row
                  </button>
                </div>

                <div className="mt-3 space-y-2.5">
                  {candidates.map((row, idx) => (
                    <div
                      key={row.id}
                      className="flex flex-col gap-2 sm:flex-row sm:items-center"
                    >
                      <input
                        type="text"
                        aria-label={`Option ${idx + 1} name`}
                        placeholder={`Option ${idx + 1}`}
                        value={row.title}
                        onChange={(e) =>
                          updateCandidate(row.id, { title: e.target.value })
                        }
                        required
                        className="flex-1 rounded-lg border border-[#E2E7EE] bg-white px-3.5 py-2.5 text-sm text-[#111827] outline-none transition placeholder:text-[#9CA3AF] focus:border-[#1D3E6A] focus:ring-2 focus:ring-[#1D3E6A]/15"
                      />
                      <input
                        type="text"
                        aria-label={`Option ${idx + 1} subtitle or party`}
                        placeholder="Party or subtitle (optional)"
                        value={row.subtitleOrParty}
                        onChange={(e) =>
                          updateCandidate(row.id, {
                            subtitleOrParty: e.target.value,
                          })
                        }
                        className="flex-1 rounded-lg border border-[#E2E7EE] bg-white px-3.5 py-2.5 text-sm text-[#111827] outline-none transition placeholder:text-[#9CA3AF] focus:border-[#1D3E6A] focus:ring-2 focus:ring-[#1D3E6A]/15"
                      />
                      <button
                        type="button"
                        disabled={candidates.length <= 1}
                        onClick={() => removeCandidateRow(row.id)}
                        className="shrink-0 rounded-lg px-2.5 py-2 text-xs font-medium text-[#5B6472] transition hover:bg-[#FEF3F2] hover:text-[#B42318] disabled:opacity-30"
                      >
                        Remove
                      </button>
                    </div>
                  ))}

                  <div className="rounded-lg border border-dashed border-[#CBD5E1] bg-[#F6F7F9] px-3.5 py-2.5 text-sm text-[#5B6472]">
                    None of the Above (added automatically)
                  </div>
                </div>
              </div>

              <div className="flex justify-end pt-2">
                <button
                  type="submit"
                  disabled={isPublishing}
                  className="rounded-lg bg-[#1D3E6A] px-6 py-3 text-sm font-medium text-white transition hover:bg-[#163154] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D3E6A] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {isPublishing ? "Publishing..." : "Publish Vote"}
                </button>
              </div>
            </form>
          </section>
        )}

        {/* Tab 2: Tally Unlock (3-of-5 Shamir .share downloads & post-election unlock) */}
        {activeTab === "TALLY" && (
          <div className="mt-6 space-y-6">
            {/* Newly Created Vote Share Downloads */}
            {newShares && (
              <section
                data-testid="trustee-shares-banner"
                className="rounded-2xl border border-[#C7D6EA] bg-[#EDF2F8] p-6"
              >
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <h2 className="text-base font-semibold text-[#111827]">
                      Download Key Shares for {newShares.title}
                    </h2>
                    <p className="mt-1 text-sm text-[#5B6472]">
                      Save all {newShares.totalSharesN} files now. Any{" "}
                      {newShares.thresholdK} are required to unlock results
                      after voting closes.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleDownloadAllShares}
                    className="rounded-lg bg-[#1D3E6A] px-4 py-2 text-xs font-medium text-white transition hover:bg-[#163154]"
                  >
                    Download All ({downloadedIndices.size}/
                    {newShares.totalSharesN})
                  </button>
                </div>

                <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-5">
                  {newShares.trusteeShares.map((share) => {
                    const isDone = downloadedIndices.has(share.trusteeIndex);
                    return (
                      <button
                        key={share.trusteeIndex}
                        type="button"
                        onClick={() => handleDownloadShare(share)}
                        className={`rounded-xl border px-3 py-2.5 text-center text-xs font-medium transition ${
                          isDone
                            ? "border-[#BBE0CE] bg-[#ECF6F1] text-[#1E6B4B]"
                            : "border-[#E2E7EE] bg-white text-[#111827] hover:border-[#1D3E6A]"
                        }`}
                      >
                        Share {share.trusteeIndex}
                        <span className="mt-0.5 block text-[11px] opacity-75">
                          {isDone ? "Saved" : "Download"}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </section>
            )}

            {/* Post-Election Unlock Dropzone */}
            <section className="rounded-2xl border border-[#E2E7EE] bg-white p-6">
              <h2 className="text-lg font-semibold text-[#111827]">
                Unlock Closed Votes
              </h2>

              {closedElections.length === 0 ? (
                <p className="mt-3 text-sm text-[#5B6472]">
                  No votes are waiting to be tallied right now.
                </p>
              ) : (
                <div className="mt-4 space-y-5">
                  {closedElections.map((election) => {
                    const loadedShares = loadedSharesById[election.id] ?? [];
                    const isTallying = tallyingId === election.id;
                    const tallyError = tallyErrorById[election.id];
                    const tallySuccess = tallySuccessById[election.id];

                    return (
                      <div
                        key={election.id}
                        className="rounded-xl border border-[#E2E7EE] p-5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <h3 className="text-base font-semibold text-[#111827]">
                              {election.title}
                            </h3>
                            <p className="mt-0.5 text-xs text-[#5B6472]">
                              Closed {formatDateTime(election.endTime)}
                            </p>
                          </div>
                          <span className="text-xs font-medium text-[#5B6472]">
                            {loadedShares.length} / {election.thresholdK} shares
                            loaded
                          </span>
                        </div>

                        {tallyError && (
                          <div
                            role="alert"
                            className="mt-3 rounded-lg border border-[#F5C6C2] bg-[#FEF3F2] px-3.5 py-2.5 text-sm text-[#B42318]"
                          >
                            {tallyError}
                          </div>
                        )}

                        {tallySuccess && (
                          <div className="mt-3 rounded-lg border border-[#BBE0CE] bg-[#ECF6F1] px-3.5 py-2.5 text-sm text-[#1E6B4B]">
                            {tallySuccess}
                          </div>
                        )}

                        <div
                          data-testid="threshold-unlock-dropzone"
                          onDragOver={(e) => {
                            e.preventDefault();
                            setDragOverId(election.id);
                          }}
                          onDragLeave={() => setDragOverId(null)}
                          onDrop={(e) => {
                            e.preventDefault();
                            setDragOverId(null);
                            if (e.dataTransfer.files?.length) {
                              void handleAddShareFiles(
                                election,
                                e.dataTransfer.files
                              );
                            }
                          }}
                          className={`mt-4 rounded-xl border border-dashed p-6 text-center transition ${
                            dragOverId === election.id
                              ? "border-[#1D3E6A] bg-[#EDF2F8]"
                              : "border-[#CBD5E1] bg-[#F6F7F9]"
                          }`}
                        >
                          <p className="text-sm text-[#5B6472]">
                            Drop at least {election.thresholdK} of{" "}
                            {election.totalSharesN} .share files here
                          </p>

                          {loadedShares.length > 0 && (
                            <div className="mt-3 flex flex-wrap justify-center gap-2">
                              {loadedShares.map((share) => (
                                <span
                                  key={share.trusteeIndex}
                                  className="inline-flex items-center gap-1.5 rounded-full border border-[#E2E7EE] bg-white px-3 py-1 text-xs font-medium text-[#111827]"
                                >
                                  Share {share.trusteeIndex}
                                  <button
                                    type="button"
                                    disabled={isTallying}
                                    onClick={() =>
                                      handleRemoveShare(
                                        election.id,
                                        share.trusteeIndex
                                      )
                                    }
                                    aria-label={`Remove share ${share.trusteeIndex}`}
                                    className="text-[#5B6472] hover:text-[#B42318]"
                                  >
                                    ×
                                  </button>
                                </span>
                              ))}
                            </div>
                          )}

                          <div className="mt-4 flex flex-wrap justify-center gap-2.5">
                            <label className="cursor-pointer rounded-lg bg-[#1D3E6A] px-4 py-2 text-xs font-medium text-white transition hover:bg-[#163154]">
                              {isTallying
                                ? "Unlocking..."
                                : "Choose .share Files"}
                              <input
                                type="file"
                                multiple
                                accept=".share,.json,application/json"
                                disabled={isTallying}
                                onChange={(e) => {
                                  if (e.target.files?.length) {
                                    void handleAddShareFiles(
                                      election,
                                      e.target.files
                                    );
                                  }
                                  e.target.value = "";
                                }}
                                className="hidden"
                              />
                            </label>

                            {loadedShares.length >= election.thresholdK &&
                              !isTallying && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    void submitSharesForTally(
                                      election,
                                      loadedShares
                                    )
                                  }
                                  className="rounded-lg border border-[#1E6B4B] bg-[#ECF6F1] px-4 py-2 text-xs font-medium text-[#1E6B4B] transition hover:bg-[#DCEFE5]"
                                >
                                  Publish Final Tally
                                </button>
                              )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {/* All Votes Overview */}
            {elections.length > 0 && (
              <section className="rounded-2xl border border-[#E2E7EE] bg-white p-6">
                <h2 className="text-base font-semibold text-[#111827]">
                  All Votes
                </h2>
                <ul className="mt-4 divide-y divide-[#E2E7EE]">
                  {elections.map((election) => (
                    <li
                      key={election.id}
                      className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-medium text-[#111827]">
                          {election.title}
                        </p>
                        <p className="text-xs text-[#5B6472]">
                          {VOTE_TYPE_LABELS[election.electionType] ??
                            election.electionType}
                          {", "}
                          {formatDateTime(election.startTime)} to{" "}
                          {formatDateTime(election.endTime)}
                        </p>
                      </div>
                      <span
                        className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium ${
                          election.status === "PUBLISHED"
                            ? "bg-[#ECF6F1] text-[#1E6B4B]"
                            : election.status === "ACTIVE"
                              ? "bg-[#EDF2F8] text-[#1D3E6A]"
                              : "bg-[#F6F7F9] text-[#5B6472]"
                        }`}
                      >
                        {STATUS_LABELS[election.status] ?? election.status}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
