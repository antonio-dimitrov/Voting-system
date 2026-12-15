/**
 * Browser-safe Web Crypto API helpers for client-side RSA-OAEP (SHA-256) ballot encryption.
 * Uses `globalThis.crypto.subtle` so the same module works in modern browsers and Node 22+ tests.
 */

export interface PlaintextBallotPayload {
  optionId: string;
  nonce: string;
}

export interface EncryptedBallotResult {
  encryptedVote: string;
  nonce: string;
}

function getWebCrypto(): Crypto {
  if (typeof globalThis.crypto === "undefined" || !globalThis.crypto.subtle) {
    throw new Error(
      "Web Crypto API (crypto.subtle) is unavailable in this browser context. Please use HTTPS or localhost."
    );
  }
  return globalThis.crypto;
}

function base64ToUint8Array(base64: string): Uint8Array {
  if (typeof globalThis.atob === "function") {
    const binary = globalThis.atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }
  return Uint8Array.from(Buffer.from(base64, "base64"));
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

/**
 * Strips SPKI PEM headers/whitespace and decodes the DER key bytes into an ArrayBuffer.
 */
export function spkiPemToArrayBuffer(publicKeyPem: string): ArrayBuffer {
  const normalized = publicKeyPem.trim();
  if (
    !normalized.includes("-----BEGIN PUBLIC KEY-----") ||
    !normalized.includes("-----END PUBLIC KEY-----")
  ) {
    throw new Error("Invalid SPKI public key PEM format.");
  }

  const base64Body = normalized
    .replace(/-----BEGIN PUBLIC KEY-----/g, "")
    .replace(/-----END PUBLIC KEY-----/g, "")
    .replace(/\s+/g, "");

  if (!base64Body) {
    throw new Error("Empty SPKI public key PEM body.");
  }

  const bytes = base64ToUint8Array(base64Body);
  return bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength
  ) as ArrayBuffer;
}

/**
 * Generates a cryptographically random 16-byte (128-bit) lowercase hex nonce.
 */
export function generateBallotNonceHex(): string {
  const webCrypto = getWebCrypto();
  const nonceBytes = new Uint8Array(16);
  webCrypto.getRandomValues(nonceBytes);

  return Array.from(nonceBytes, (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
}

/**
 * Imports an election SPKI PEM public key for RSA-OAEP with SHA-256 encryption.
 */
export async function importElectionPublicKey(
  publicKeyPem: string
): Promise<CryptoKey> {
  const webCrypto = getWebCrypto();
  const spkiDer = spkiPemToArrayBuffer(publicKeyPem);

  return webCrypto.subtle.importKey(
    "spki",
    spkiDer,
    {
      name: "RSA-OAEP",
      hash: "SHA-256",
    },
    false,
    ["encrypt"]
  );
}

/**
 * Encrypts `{"optionId": "...", "nonce": "<random-16-byte-hex>"}` locally using
 * `window.crypto.subtle.encrypt` (RSA-OAEP with SHA-256) and returns base64 ciphertext.
 */
export async function encryptBallotChoice(
  publicKeyPem: string,
  optionId: string
): Promise<EncryptedBallotResult> {
  const trimmedOptionId = optionId.trim();
  if (!trimmedOptionId) {
    throw new Error("A ballot option must be selected before encryption.");
  }

  const webCrypto = getWebCrypto();
  const cryptoKey = await importElectionPublicKey(publicKeyPem);
  const nonce = generateBallotNonceHex();

  const payload: PlaintextBallotPayload = {
    optionId: trimmedOptionId,
    nonce,
  };

  const encodedPayload = new TextEncoder().encode(JSON.stringify(payload));
  const encryptedBuffer = await webCrypto.subtle.encrypt(
    { name: "RSA-OAEP" },
    cryptoKey,
    encodedPayload
  );

  return {
    encryptedVote: arrayBufferToBase64(encryptedBuffer),
    nonce,
  };
}
