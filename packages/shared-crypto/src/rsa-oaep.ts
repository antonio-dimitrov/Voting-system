/**
 * Browser-safe Web Crypto API helpers for client-side RSA-OAEP (SHA-256) ballot encryption
 * and SHA-256 receipt hashing. Uses `globalThis.crypto.subtle` with zero `node:*` imports.
 */

import {
  arrayBufferToBase64,
  pemToDerBytes,
  uint8ArrayToArrayBuffer,
  uint8ArrayToHex,
} from "./base64";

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

/**
 * Strips SPKI PEM headers/whitespace and decodes the DER key bytes into an ArrayBuffer.
 */
export function spkiPemToArrayBuffer(publicKeyPem: string): ArrayBuffer {
  const bytes = pemToDerBytes(publicKeyPem, "PUBLIC KEY");
  return uint8ArrayToArrayBuffer(bytes);
}

/**
 * Generates a cryptographically random 16-byte (128-bit) lowercase hex nonce.
 */
export function generateBallotNonceHex(): string {
  const webCrypto = getWebCrypto();
  const nonceBytes = new Uint8Array(16);
  webCrypto.getRandomValues(nonceBytes);
  return uint8ArrayToHex(nonceBytes);
}

/**
 * Computes a lowercase hex SHA-256 digest of a UTF-8 string or raw bytes using Web Crypto.
 */
export async function computeSha256Hex(
  input: string | Uint8Array
): Promise<string> {
  const webCrypto = getWebCrypto();
  const data =
    typeof input === "string"
      ? new TextEncoder().encode(input)
      : input;
  const digest = await webCrypto.subtle.digest(
    "SHA-256",
    uint8ArrayToArrayBuffer(data)
  );
  return uint8ArrayToHex(new Uint8Array(digest));
}

/**
 * Computes the deterministic SHA-256 receipt hash for an encrypted ballot payload:
 * `receiptHash = SHA-256(encryptedVote)`.
 */
export async function computeReceiptHash(encryptedVote: string): Promise<string> {
  return computeSha256Hex(encryptedVote.trim());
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
