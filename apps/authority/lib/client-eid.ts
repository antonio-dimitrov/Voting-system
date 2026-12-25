/**
 * Browser-safe Web Crypto API helpers and localStorage / `.eid` file wallet
 * for the Simulated Estonian Smart Card (ECDSA P-256 auth & signing keypairs).
 *
 * Security Invariants #2 & #4:
 * - Virtual ID Card files and browser storage NEVER contain raw EGNs, egn_hash,
 *   PIN1, PIN2, PUK, or plaintext ballot selections.
 */

export const VIRTUAL_CARD_STORAGE_KEY = "evoting_virtual_id_cards_v1";
export const VIRTUAL_CARD_ISSUER =
  "Republic of Bulgaria — National E-Voting Authority";

export interface VirtualIdCardFile {
  version: 1;
  issuer: string;
  cardNumber: string;
  holderName: string;
  issuedAt: string;
  authPublicKey: string;
  authPrivateKey: string;
  signPublicKey: string;
  signPrivateKey: string;
}

export interface GeneratedVirtualCardKeyPairs {
  authPublicKey: string;
  authPrivateKey: string;
  signPublicKey: string;
  signPrivateKey: string;
}

function getWebCrypto(): Crypto {
  if (typeof globalThis.crypto === "undefined" || !globalThis.crypto.subtle) {
    throw new Error(
      "Web Crypto API (crypto.subtle) is unavailable in this browser context. Please use HTTPS or localhost."
    );
  }
  return globalThis.crypto;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  if (typeof globalThis.btoa === "function") {
    let binary = "";
    for (let i = 0; i < bytes.length; i += 1) {
      binary += String.fromCharCode(bytes[i]);
    }
    return globalThis.btoa(binary);
  }
  return Buffer.from(bytes).toString("base64");
}

function base64ToArrayBuffer(base64: string): ArrayBuffer {
  if (typeof globalThis.atob === "function") {
    const binary = globalThis.atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes.buffer;
  }
  const buf = Buffer.from(base64, "base64");
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}

function formatAsPem(base64Body: string, label: "PUBLIC KEY" | "PRIVATE KEY"): string {
  const lines: string[] = [];
  for (let i = 0; i < base64Body.length; i += 64) {
    lines.push(base64Body.slice(i, i + 64));
  }
  return `-----BEGIN ${label}-----\n${lines.join("\n")}\n-----END ${label}-----`;
}

function pemToDerArrayBuffer(
  pem: string,
  label: "PUBLIC KEY" | "PRIVATE KEY"
): ArrayBuffer {
  const beginHeader = `-----BEGIN ${label}-----`;
  const endHeader = `-----END ${label}-----`;
  const normalized = pem.trim();
  if (!normalized.includes(beginHeader) || !normalized.includes(endHeader)) {
    throw new Error(`Invalid ${label} PEM format.`);
  }
  const base64Body = normalized
    .replace(beginHeader, "")
    .replace(endHeader, "")
    .replace(/\s+/g, "");
  return base64ToArrayBuffer(base64Body);
}

async function generateEcP256PairPem(): Promise<{
  publicKeyPem: string;
  privateKeyPem: string;
}> {
  const webCrypto = getWebCrypto();
  const keyPair = await webCrypto.subtle.generateKey(
    {
      name: "ECDSA",
      namedCurve: "P-256",
    },
    true,
    ["sign", "verify"]
  );

  const [spkiDer, pkcs8Der] = await Promise.all([
    webCrypto.subtle.exportKey("spki", keyPair.publicKey),
    webCrypto.subtle.exportKey("pkcs8", keyPair.privateKey),
  ]);

  return {
    publicKeyPem: formatAsPem(arrayBufferToBase64(spkiDer), "PUBLIC KEY"),
    privateKeyPem: formatAsPem(arrayBufferToBase64(pkcs8Der), "PRIVATE KEY"),
  };
}

/**
 * Generates independent ECDSA P-256 Authentication (PIN1) and Signing (PIN2) keypairs
 * strictly inside the client browser using Web Crypto API.
 */
export async function generateVirtualCardKeyPairs(): Promise<GeneratedVirtualCardKeyPairs> {
  const [auth, sign] = await Promise.all([
    generateEcP256PairPem(),
    generateEcP256PairPem(),
  ]);

  return {
    authPublicKey: auth.publicKeyPem,
    authPrivateKey: auth.privateKeyPem,
    signPublicKey: sign.publicKeyPem,
    signPrivateKey: sign.privateKeyPem,
  };
}

/**
 * Signs a UTF-8 challenge string using an ECDSA P-256 PKCS8 PEM private key,
 * returning a base64-encoded IEEE P1363 (64-byte raw r||s) signature.
 */
export async function signChallengeWithCardKey(
  privateKeyPem: string,
  challenge: string
): Promise<string> {
  const webCrypto = getWebCrypto();
  const pkcs8Der = pemToDerArrayBuffer(privateKeyPem, "PRIVATE KEY");

  const privateKey = await webCrypto.subtle.importKey(
    "pkcs8",
    pkcs8Der,
    {
      name: "ECDSA",
      namedCurve: "P-256",
    },
    false,
    ["sign"]
  );

  const encodedChallenge = new TextEncoder().encode(challenge);
  const signatureBuffer = await webCrypto.subtle.sign(
    {
      name: "ECDSA",
      hash: "SHA-256",
    },
    privateKey,
    encodedChallenge
  );

  return arrayBufferToBase64(signatureBuffer);
}

const FORBIDDEN_CARD_FIELDS = new Set([
  "egn",
  "egnhash",
  "pin1",
  "pin2",
  "puk",
  "pin1hash",
  "pin2hash",
  "pukhash",
]);

/**
 * Validates and parses a `.eid` Virtual ID Card JSON payload.
 */
export function parseEidCardFile(rawJson: string): VirtualIdCardFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error("The selected file is not valid JSON.");
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Invalid Virtual ID Card structure.");
  }

  const obj = parsed as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_CARD_FIELDS.has(key.toLowerCase().replace(/[_-]/g, ""))) {
      throw new Error("Invalid Virtual ID Card file: unexpected sensitive field.");
    }
  }

  const cardNumber = typeof obj.cardNumber === "string" ? obj.cardNumber.trim() : "";
  const holderName = typeof obj.holderName === "string" ? obj.holderName.trim() : "";
  const issuedAt = typeof obj.issuedAt === "string" ? obj.issuedAt.trim() : "";
  const issuer =
    typeof obj.issuer === "string" && obj.issuer.trim().length > 0
      ? obj.issuer.trim()
      : VIRTUAL_CARD_ISSUER;
  const authPublicKey =
    typeof obj.authPublicKey === "string" ? obj.authPublicKey.trim() : "";
  const authPrivateKey =
    typeof obj.authPrivateKey === "string" ? obj.authPrivateKey.trim() : "";
  const signPublicKey =
    typeof obj.signPublicKey === "string" ? obj.signPublicKey.trim() : "";
  const signPrivateKey =
    typeof obj.signPrivateKey === "string" ? obj.signPrivateKey.trim() : "";

  if (!/^BG-EID-\d{6}$/.test(cardNumber)) {
    throw new Error("Invalid Virtual ID Card number format.");
  }
  if (!holderName) {
    throw new Error("Virtual ID Card is missing holderName.");
  }
  if (
    !authPublicKey.includes("-----BEGIN PUBLIC KEY-----") ||
    !signPublicKey.includes("-----BEGIN PUBLIC KEY-----") ||
    !authPrivateKey.includes("-----BEGIN PRIVATE KEY-----") ||
    !signPrivateKey.includes("-----BEGIN PRIVATE KEY-----")
  ) {
    throw new Error("Virtual ID Card is missing valid ECDSA P-256 key material.");
  }

  return {
    version: 1,
    issuer,
    cardNumber,
    holderName,
    issuedAt: issuedAt || new Date().toISOString(),
    authPublicKey,
    authPrivateKey,
    signPublicKey,
    signPrivateKey,
  };
}

/**
 * Loads all Virtual ID Cards currently saved in browser localStorage.
 */
export function loadStoredCards(): VirtualIdCardFile[] {
  if (typeof window === "undefined") {
    return [];
  }

  try {
    const raw = window.localStorage.getItem(VIRTUAL_CARD_STORAGE_KEY);
    if (!raw) {
      return [];
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
      return [];
    }

    const cards: VirtualIdCardFile[] = [];
    for (const item of parsed) {
      try {
        cards.push(parseEidCardFile(JSON.stringify(item)));
      } catch {
        // Skip malformed entries
      }
    }
    return cards;
  } catch {
    return [];
  }
}

/**
 * Saves or updates a Virtual ID Card in browser localStorage (keyed by cardNumber).
 */
export function saveStoredCard(card: VirtualIdCardFile): VirtualIdCardFile[] {
  if (typeof window === "undefined") {
    return [card];
  }

  const existing = loadStoredCards().filter(
    (entry) => entry.cardNumber !== card.cardNumber
  );
  const updated = [card, ...existing];

  try {
    window.localStorage.setItem(
      VIRTUAL_CARD_STORAGE_KEY,
      JSON.stringify(updated)
    );
  } catch {
    // Allow in-memory usage if localStorage is restricted
  }

  return updated;
}

/**
 * Removes a Virtual ID Card from browser localStorage by cardNumber.
 */
export function removeStoredCard(cardNumber: string): VirtualIdCardFile[] {
  if (typeof window === "undefined") {
    return [];
  }

  const updated = loadStoredCards().filter(
    (entry) => entry.cardNumber !== cardNumber
  );

  try {
    window.localStorage.setItem(
      VIRTUAL_CARD_STORAGE_KEY,
      JSON.stringify(updated)
    );
  } catch {
    // Ignore storage cleanup errors
  }

  return updated;
}

/**
 * Finds a stored Virtual ID Card by exact `cardNumber`.
 */
export function findStoredCardByNumber(
  cardNumber: string
): VirtualIdCardFile | null {
  return (
    loadStoredCards().find((entry) => entry.cardNumber === cardNumber) ?? null
  );
}

/**
 * Triggers a browser download of the Virtual Smart Card as `<cardNumber>.eid` JSON.
 */
export function downloadEidCardFile(card: VirtualIdCardFile): void {
  const payload = JSON.stringify(card, null, 2);
  const blob = new Blob([payload], { type: "application/json" });
  const url = URL.createObjectURL(blob);

  const link = document.createElement("a");
  link.href = url;
  link.download = `${card.cardNumber}.eid`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
