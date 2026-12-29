"use client";

import { useCallback, useEffect, useState } from "react";
import { Pie, PieChart, ResponsiveContainer, Tooltip } from "recharts";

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
  endTime: string;
  startTime: string;
  status: "SETUP" | "ACTIVE" | "CLOSED" | "PUBLISHED";
  tally: {
    totalTalliedBallots: number;
    invalidBallotsCount: number;
    auditChainVerified: boolean;
    options: PublishedOptionResult[];
  } | null;
}

interface ResultsApiResponse {
  serverTime: string;
  elections: ElectionResultView[];
}

interface ReceiptVerificationResponse {
  found: boolean;
  receiptHash: string;
  electionTitle?: string;
  includedInOfficialTally?: boolean;
  error?: string;
}

interface DonutDatum {
  name: string;
  subtitle: string | null;
  value: number;
  percent: number;
  fill: string;
  isEmptyPlaceholder?: boolean;
}

const VOTE_TYPE_LABELS: Record<string, string> = {
  PRESIDENTIAL: "Presidential",
  PARLIAMENTARY: "Parliamentary",
  REFERENDUM: "Referendum",
  LOCAL: "Local",
};

const SLICE_COLORS = [
  "#1D3E6A",
  "#4A749E",
  "#2E7D6B",
  "#7B6D9D",
  "#B8864B",
  "#5E7B8C",
  "#A46B5E",
];
const NONE_OF_ABOVE_COLOR = "#94A3B8";
const EMPTY_RING_COLOR = "#E2E7EE";

function formatEndTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function buildChartData(
  options: PublishedOptionResult[],
  totalTallied: number
): { legendItems: DonutDatum[]; chartData: DonutDatum[] } {
  let colorIndex = 0;
  const legendItems: DonutDatum[] = options.map((opt) => {
    const fill = opt.isNoneOfAbove
      ? NONE_OF_ABOVE_COLOR
      : SLICE_COLORS[colorIndex++ % SLICE_COLORS.length];
    return {
      name: opt.title,
      subtitle: opt.subtitleOrParty,
      value: opt.certifiedVoteCount,
      percent: opt.votePercent,
      fill,
    };
  });

  if (totalTallied <= 0) {
    return {
      legendItems,
      chartData: [
        {
          name: "No votes cast",
          subtitle: null,
          value: 1,
          percent: 0,
          fill: EMPTY_RING_COLOR,
          isEmptyPlaceholder: true,
        },
      ],
    };
  }

  return {
    legendItems,
    chartData: legendItems.filter((item) => item.value > 0),
  };
}

interface CustomTooltipProps {
  active?: boolean;
  payload?: Array<{ payload: DonutDatum }>;
}

function DonutTooltip({ active, payload }: CustomTooltipProps) {
  if (!active || !payload || payload.length === 0) {
    return null;
  }

  const item = payload[0].payload;
  if (item.isEmptyPlaceholder) {
    return null;
  }

  return (
    <div className="rounded-lg border border-[#E2E7EE] bg-white px-3 py-2 text-xs shadow-sm">
      <p className="font-semibold text-[#111827]">{item.name}</p>
      <p className="mt-0.5 tabular-nums text-[#5B6472]">
        {item.value.toLocaleString()} vote{item.value === 1 ? "" : "s"} (
        {item.percent.toFixed(1)}%)
      </p>
    </div>
  );
}

export function PublicResultsClient() {
  const [data, setData] = useState<ResultsApiResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [receiptInput, setReceiptInput] = useState("");
  const [verifyingReceipt, setVerifyingReceipt] = useState(false);
  const [receiptResult, setReceiptResult] =
    useState<ReceiptVerificationResponse | null>(null);
  const [receiptError, setReceiptError] = useState<string | null>(null);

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
        throw new Error("Unable to load results right now.");
      }
      const json = (await res.json()) as ResultsApiResponse;
      setData(json);
      setLoadError(null);
    } catch (err) {
      setLoadError(
        err instanceof Error ? err.message : "Unable to load results right now."
      );
    } finally {
      if (!silent) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void fetchResults(false);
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
      setReceiptError("Enter a valid 64-character receipt code.");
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
        setReceiptError(json.error ?? "Unable to verify receipt code.");
        return;
      }
      setReceiptResult(json);
    } catch {
      setReceiptError("Unable to reach the server. Try again.");
    } finally {
      setVerifyingReceipt(false);
    }
  }

  const serverTimeMs = data ? new Date(data.serverTime).getTime() : Date.now();

  return (
    <div className="space-y-6">
      {loading && !data && (
        <div className="rounded-2xl border border-[#E2E7EE] bg-white p-10 text-center text-sm text-[#5B6472]">
          Loading results...
        </div>
      )}

      {loadError && (
        <div
          role="alert"
          className="rounded-2xl border border-[#F5C6C2] bg-[#FEF3F2] p-5 text-sm text-[#B42318]"
        >
          {loadError}
        </div>
      )}

      {data && data.elections.length === 0 && (
        <div className="rounded-2xl border border-[#E2E7EE] bg-white p-10 text-center text-sm text-[#5B6472]">
          No votes are available yet.
        </div>
      )}

      {data && data.elections.length > 0 && (
        <section className="space-y-6">
          {data.elections.map((election) => {
            const typeLabel =
              VOTE_TYPE_LABELS[election.electionType] ?? election.electionType;
            const endTimeMs = new Date(election.endTime).getTime();
            const isBeforeEndTime =
              election.status === "ACTIVE" ||
              election.status === "SETUP" ||
              endTimeMs > serverTimeMs;

            // Before end time: never show live counts
            if (isBeforeEndTime && election.status !== "PUBLISHED") {
              return (
                <article
                  key={election.id}
                  className="rounded-2xl border border-[#E2E7EE] bg-white p-6 sm:p-8"
                >
                  <span className="inline-block rounded-full bg-[#EDF2F8] px-2.5 py-0.5 text-xs font-medium text-[#1D3E6A]">
                    {typeLabel}
                  </span>
                  <h2 className="mt-2.5 text-xl font-semibold text-[#111827]">
                    {election.title}
                  </h2>
                  <p className="mt-4 rounded-xl bg-[#F6F7F9] px-4 py-3.5 text-sm text-[#5B6472]">
                    {election.status === "SETUP"
                      ? `Voting opens at ${formatEndTime(election.startTime)}. Final results will appear after ${formatEndTime(election.endTime)}.`
                      : `Voting is open. Final results will appear after ${formatEndTime(election.endTime)}.`}
                  </p>
                </article>
              );
            }

            // Closed, waiting for tally unlock
            if (election.status === "CLOSED" || !election.tally) {
              return (
                <article
                  key={election.id}
                  className="rounded-2xl border border-[#E2E7EE] bg-white p-6 sm:p-8"
                >
                  <span className="inline-block rounded-full bg-[#F6F7F9] px-2.5 py-0.5 text-xs font-medium text-[#5B6472]">
                    {typeLabel}
                  </span>
                  <h2 className="mt-2.5 text-xl font-semibold text-[#111827]">
                    {election.title}
                  </h2>
                  <p className="mt-4 rounded-xl bg-[#F6F7F9] px-4 py-3.5 text-sm text-[#5B6472]">
                    Voting has closed. Final results will appear once certified.
                  </p>
                </article>
              );
            }

            // Published: Donut chart with centered total votes and legend
            const totalVotes = election.tally.totalTalliedBallots;
            const { legendItems, chartData } = buildChartData(
              election.tally.options,
              totalVotes
            );

            return (
              <article
                key={election.id}
                className="rounded-2xl border border-[#E2E7EE] bg-white p-6 sm:p-8"
              >
                <div>
                  <span className="inline-block rounded-full bg-[#ECF6F1] px-2.5 py-0.5 text-xs font-medium text-[#1E6B4B]">
                    {typeLabel}
                  </span>
                  <h2 className="mt-2.5 text-xl font-semibold text-[#111827]">
                    {election.title}
                  </h2>
                </div>

                <div className="mt-8 grid items-center gap-8 md:grid-cols-2">
                  {/* Responsive Donut Chart */}
                  <div className="relative mx-auto h-64 w-64 max-w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie
                          data={chartData}
                          dataKey="value"
                          nameKey="name"
                          cx="50%"
                          cy="50%"
                          innerRadius="64%"
                          outerRadius="88%"
                          paddingAngle={totalVotes > 0 && chartData.length > 1 ? 2 : 0}
                          stroke="#FFFFFF"
                          strokeWidth={2}
                          isAnimationActive={false}
                        />
                        <Tooltip content={<DonutTooltip />} />
                      </PieChart>
                    </ResponsiveContainer>
                    <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
                      <span className="text-3xl font-semibold tabular-nums text-[#111827]">
                        {totalVotes.toLocaleString()}
                      </span>
                      <span className="mt-0.5 text-xs text-[#5B6472]">
                        Total votes
                      </span>
                    </div>
                  </div>

                  {/* Clean Legend List */}
                  <ul className="space-y-3">
                    {legendItems.map((item) => (
                      <li
                        key={item.name}
                        className="flex items-center justify-between gap-4 border-b border-[#F1F5F9] pb-3 last:border-b-0 last:pb-0"
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          <span
                            className="h-3 w-3 shrink-0 rounded-full"
                            style={{ backgroundColor: item.fill }}
                            aria-hidden="true"
                          />
                          <div className="min-w-0">
                            <p className="truncate text-sm font-medium text-[#111827]">
                              {item.name}
                            </p>
                            {item.subtitle && (
                              <p className="truncate text-xs text-[#5B6472]">
                                {item.subtitle}
                              </p>
                            )}
                          </div>
                        </div>
                        <div className="shrink-0 text-right">
                          <p className="text-sm font-semibold tabular-nums text-[#111827]">
                            {item.percent.toFixed(1)}%
                          </p>
                          <p className="text-xs tabular-nums text-[#5B6472]">
                            {item.value.toLocaleString()}
                          </p>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              </article>
            );
          })}
        </section>
      )}

      {/* Compact, Unobtrusive Receipt Verifier Bar */}
      <section className="rounded-xl border border-[#E2E7EE] bg-white px-4 py-3.5">
        <form
          onSubmit={handleVerifyReceipt}
          className="flex flex-col gap-2.5 sm:flex-row sm:items-center"
        >
          <label
            htmlFor="receipt-verify-input"
            className="shrink-0 text-xs font-medium text-[#5B6472]"
          >
            Verify receipt
          </label>
          <input
            id="receipt-verify-input"
            type="text"
            value={receiptInput}
            onChange={(e) => setReceiptInput(e.target.value)}
            placeholder="Paste optional 64-character receipt code"
            className="min-w-0 flex-1 rounded-lg border border-[#E2E7EE] bg-[#F6F7F9] px-3 py-1.5 font-mono text-xs text-[#111827] outline-none transition placeholder:font-sans placeholder:text-[#9CA3AF] focus:border-[#1D3E6A] focus:bg-white"
          />
          <button
            type="submit"
            disabled={verifyingReceipt || receiptInput.trim().length === 0}
            className="shrink-0 rounded-lg border border-[#E2E7EE] bg-white px-3.5 py-1.5 text-xs font-medium text-[#111827] transition hover:bg-[#EDF2F8] hover:border-[#C7D6EA] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {verifyingReceipt ? "Checking..." : "Verify"}
          </button>
        </form>

        {receiptError && (
          <p role="alert" className="mt-2.5 text-xs text-[#B42318]">
            {receiptError}
          </p>
        )}

        {receiptResult && (
          <p
            data-testid="receipt-verification-result"
            className={`mt-2.5 text-xs font-medium ${
              receiptResult.found ? "text-[#1E6B4B]" : "text-[#5B6472]"
            }`}
          >
            {receiptResult.found
              ? `Receipt recorded${receiptResult.electionTitle ? ` for ${receiptResult.electionTitle}` : ""}${receiptResult.includedInOfficialTally ? " and included in the final tally." : "."}`
              : "No matching receipt was found."}
          </p>
        )}
      </section>
    </div>
  );
}
