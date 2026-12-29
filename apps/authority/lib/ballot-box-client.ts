/**
 * Zero-Trust HTTP client for reading public election metadata from the isolated
 * Ballot Box service (port 3002). The Authority service NEVER connects to ballot_db.
 */

export interface PublicElectionSummary {
  id: string;
  title: string;
  electionType: "PRESIDENTIAL" | "PARLIAMENTARY" | "REFERENDUM" | "LOCAL";
  maxSelections: number;
  electionDate: string;
  startTime: string;
  endTime: string;
  status: "SETUP" | "ACTIVE" | "CLOSED" | "PUBLISHED";
  isWithinWindow: boolean;
  decreeNumber: string | null;
}

export interface PublicBallotOption {
  id: string;
  optionNumber: number;
  title: string;
  subtitleOrParty: string | null;
  isNoneOfAbove: boolean;
}

export interface PublicElectionDetail extends PublicElectionSummary {
  publicKeyPem: string;
  ballotOptions: PublicBallotOption[];
}

export function getBallotBoxBaseUrl(): string {
  return (
    process.env.BALLOT_BOX_URL ??
    process.env.NEXT_PUBLIC_BALLOT_BOX_URL ??
    "http://localhost:3002"
  ).replace(/\/+$/, "");
}

export function getRelayBaseUrl(): string {
  return (
    process.env.RELAY_URL ??
    process.env.NEXT_PUBLIC_RELAY_URL ??
    "http://localhost:3001"
  ).replace(/\/+$/, "");
}

export function getPublicBallotBoxBaseUrl(): string {
  return (
    process.env.NEXT_PUBLIC_BALLOT_BOX_URL ??
    process.env.BALLOT_BOX_URL ??
    "http://localhost:3002"
  ).replace(/\/+$/, "");
}

export function getPublicRelayBaseUrl(): string {
  return (
    process.env.NEXT_PUBLIC_RELAY_URL ??
    process.env.RELAY_URL ??
    "http://localhost:3001"
  ).replace(/\/+$/, "");
}

/**
 * Fetches public election summaries from `GET ${BALLOT_BOX_URL}/api/elections`.
 */
export async function fetchPublicElections(): Promise<PublicElectionSummary[]> {
  const url = `${getBallotBoxBaseUrl()}/api/elections`;
  const response = await fetch(url, {
    method: "GET",
    cache: "no-store",
  });

  if (!response.ok) {
    throw new Error(`Failed to fetch public elections (${response.status}).`);
  }

  const data = (await response.json()) as {
    elections?: PublicElectionSummary[];
  };
  return Array.isArray(data.elections) ? data.elections : [];
}

/**
 * Fetches a single election's public metadata, ballot options, and RSA-OAEP public key
 * from `GET ${BALLOT_BOX_URL}/api/elections/${electionId}`.
 */
export async function fetchPublicElectionById(
  electionId: string
): Promise<PublicElectionDetail | null> {
  const url = `${getBallotBoxBaseUrl()}/api/elections/${encodeURIComponent(electionId)}`;
  const response = await fetch(url, {
    method: "GET",
    cache: "no-store",
  });

  if (response.status === 404) {
    return null;
  }

  if (!response.ok) {
    throw new Error(
      `Failed to fetch election ${electionId} from Ballot Box (${response.status}).`
    );
  }

  const data = (await response.json()) as { election?: PublicElectionDetail };
  return data.election ?? null;
}

/**
 * Selects the nearest active or upcoming election for 18+ EGN age verification:
 * 1. Earliest ACTIVE election by electionDate
 * 2. Else earliest upcoming SETUP election
 * 3. Else latest election fallback
 */
export async function findReferenceElectionFromBallotBox(): Promise<{
  id: string;
  title: string;
  election_date: Date;
  status: string;
} | null> {
  let elections: PublicElectionSummary[];
  try {
    elections = await fetchPublicElections();
  } catch (err) {
    console.warn("[authority] Unable to reach Ballot Box for reference election:", err);
    return null;
  }

  if (elections.length === 0) {
    return null;
  }

  const sorted = [...elections].sort((a, b) =>
    a.electionDate.localeCompare(b.electionDate)
  );

  const pick =
    sorted.find((e) => e.status === "ACTIVE") ??
    sorted.find((e) => e.status === "SETUP") ??
    sorted[sorted.length - 1];

  return {
    id: pick.id,
    title: pick.title,
    election_date: new Date(`${pick.electionDate}T00:00:00.000Z`),
    status: pick.status,
  };
}
