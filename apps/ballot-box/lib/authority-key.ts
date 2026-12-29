import { importBlindRsaPublicKey } from "@evoting/shared-crypto/blind-rsa";

export interface PinnedAuthorityBlindKey {
  keyId: string;
  suite: string;
  publicKeyPem: string;
  publicKey: CryptoKey;
  fetchedAt: number;
}

const KEY_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

const globalForPinnedKey = globalThis as unknown as {
  evotingPinnedAuthorityBlindKey?: PinnedAuthorityBlindKey | null;
};

export function getAuthorityBaseUrl(): string {
  return (
    process.env.AUTHORITY_URL ??
    process.env.NEXT_PUBLIC_AUTHORITY_URL ??
    "http://localhost:3000"
  ).replace(/\/+$/, "");
}

export function getPublicAuthorityBaseUrl(): string {
  return (
    process.env.NEXT_PUBLIC_AUTHORITY_URL ??
    process.env.AUTHORITY_URL ??
    "http://localhost:3000"
  ).replace(/\/+$/, "");
}

export function resetPinnedAuthorityKeyCache(): void {
  globalForPinnedKey.evotingPinnedAuthorityBlindKey = null;
}

/**
 * Fetches and pins the Authority's RFC 9474 Blind RSA public key from
 * `GET ${AUTHORITY_URL}/api/blind-public-key` (or static `AUTHORITY_BLIND_PUBLIC_KEY_PEM` env var).
 * The Ballot Box NEVER touches `authority_db`.
 */
export async function getPinnedAuthorityBlindPublicKey(options?: {
  forceRefresh?: boolean;
}): Promise<PinnedAuthorityBlindKey> {
  const forceRefresh = Boolean(options?.forceRefresh);
  const now = Date.now();

  const cached = globalForPinnedKey.evotingPinnedAuthorityBlindKey;
  if (!forceRefresh && cached && now - cached.fetchedAt < KEY_CACHE_TTL_MS) {
    return cached;
  }

  const staticPem = process.env.AUTHORITY_BLIND_PUBLIC_KEY_PEM?.trim();
  if (staticPem) {
    const normalizedPem = staticPem.replace(/\\n/g, "\n");
    const publicKey = await importBlindRsaPublicKey(normalizedPem);
    const pinned: PinnedAuthorityBlindKey = {
      keyId: "ENV-PINNED-AUTHORITY-KEY",
      suite: "RSABSSA-SHA384-PSS-Randomized",
      publicKeyPem: normalizedPem,
      publicKey,
      fetchedAt: now,
    };
    globalForPinnedKey.evotingPinnedAuthorityBlindKey = pinned;
    return pinned;
  }

  const url = `${getAuthorityBaseUrl()}/api/blind-public-key`;
  const response = await fetch(url, {
    method: "GET",
    cache: "no-store",
  });

  if (!response.ok) {
    throw new Error(
      `Failed to fetch Authority Blind RSA public key from ${url} (${response.status}).`
    );
  }

  const data = (await response.json()) as {
    keyId?: string;
    suite?: string;
    publicKeyPem?: string;
  };

  if (!data.publicKeyPem || typeof data.publicKeyPem !== "string") {
    throw new Error("Authority did not return a valid Blind RSA public key PEM.");
  }

  const publicKey = await importBlindRsaPublicKey(data.publicKeyPem);
  const pinned: PinnedAuthorityBlindKey = {
    keyId: data.keyId ?? "AUTHORITY-BLIND-KEY",
    suite: data.suite ?? "RSABSSA-SHA384-PSS-Randomized",
    publicKeyPem: data.publicKeyPem,
    publicKey,
    fetchedAt: now,
  };

  globalForPinnedKey.evotingPinnedAuthorityBlindKey = pinned;
  return pinned;
}
