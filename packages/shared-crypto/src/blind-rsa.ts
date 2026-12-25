/**
 * RFC 9474 RSA Blind Signatures helpers using `@cloudflare/blindrsa-ts`
 * with the `RSABSSA.SHA384.PSS.Randomized()` suite.
 *
 * Browser- and Node-safe: uses ONLY `globalThis.crypto` and `@cloudflare/blindrsa-ts`
 * (zero `node:*` imports).
 */

import { RSABSSA } from "@cloudflare/blindrsa-ts";
import { derBytesToPem, pemToDerBytes, uint8ArrayToArrayBuffer } from "./base64";
import { computeSha256Hex } from "./rsa-oaep";

export const BLIND_RSA_SUITE_NAME = "RSABSSA-SHA384-PSS-Randomized";
export const BLIND_RSA_MODULUS_LENGTH = 2048;

export interface GeneratedBlindRsaKeyPair {
  suite: string;
  publicKeyPem: string;
  privateKeyPem: string;
  publicKey: CryptoKey;
  privateKey: CryptoKey;
}

export interface BlindedTokenBundle {
  token: Uint8Array;
  preparedMsg: Uint8Array;
  blindedMsg: Uint8Array;
  inv: Uint8Array;
}

function getWebCrypto(): Crypto {
  if (typeof globalThis.crypto === "undefined" || !globalThis.crypto.subtle) {
    throw new Error(
      "Web Crypto API (crypto.subtle) is unavailable in this environment."
    );
  }
  return globalThis.crypto;
}

export function getBlindRsaSuite() {
  return RSABSSA.SHA384.PSS.Randomized();
}

/**
 * Generates a 2048-bit RFC 9474 Blind RSA keypair and exports SPKI / PKCS#8 PEM strings.
 */
export async function generateBlindRsaKeyPairPem(): Promise<GeneratedBlindRsaKeyPair> {
  const webCrypto = getWebCrypto();
  const suite = getBlindRsaSuite();

  const keyPair = await suite.generateKey({
    publicExponent: Uint8Array.from([1, 0, 1]), // 65537
    modulusLength: BLIND_RSA_MODULUS_LENGTH,
  });

  const [spkiDer, pkcs8Der] = await Promise.all([
    webCrypto.subtle.exportKey("spki", keyPair.publicKey),
    webCrypto.subtle.exportKey("pkcs8", keyPair.privateKey),
  ]);

  return {
    suite: BLIND_RSA_SUITE_NAME,
    publicKeyPem: derBytesToPem(new Uint8Array(spkiDer), "PUBLIC KEY"),
    privateKeyPem: derBytesToPem(new Uint8Array(pkcs8Der), "PRIVATE KEY"),
    publicKey: keyPair.publicKey,
    privateKey: keyPair.privateKey,
  };
}

/**
 * Imports an Authority SPKI PEM public key for RFC 9474 Blind RSA operations.
 * NOTE: `extractable: true` is required because `@cloudflare/blindrsa-ts` exports
 * JWK parameters (`n`, `e`) internally for modular blinding arithmetic.
 */
export async function importBlindRsaPublicKey(
  publicKeyPem: string
): Promise<CryptoKey> {
  const webCrypto = getWebCrypto();
  const derBytes = pemToDerBytes(publicKeyPem, "PUBLIC KEY");
  return webCrypto.subtle.importKey(
    "spki",
    uint8ArrayToArrayBuffer(derBytes),
    {
      name: "RSA-PSS",
      hash: "SHA-384",
    },
    true,
    ["verify"]
  );
}

/**
 * Imports an Authority PKCS#8 PEM private key for RFC 9474 Blind RSA blind-signing.
 * NOTE: `extractable: true` is required because `@cloudflare/blindrsa-ts` exports
 * JWK parameters (`n`, `d`, etc.) internally during blind signing.
 */
export async function importBlindRsaPrivateKey(
  privateKeyPem: string
): Promise<CryptoKey> {
  const webCrypto = getWebCrypto();
  const derBytes = pemToDerBytes(privateKeyPem, "PRIVATE KEY");
  return webCrypto.subtle.importKey(
    "pkcs8",
    uint8ArrayToArrayBuffer(derBytes),
    {
      name: "RSA-PSS",
      hash: "SHA-384",
    },
    true,
    ["sign"]
  );
}

/**
 * Generates cryptographically random token bytes (default 32 bytes).
 */
export function generateRandomTokenBytes(length = 32): Uint8Array {
  const webCrypto = getWebCrypto();
  const token = new Uint8Array(length);
  webCrypto.getRandomValues(token);
  return token;
}

/**
 * Client-side Step 1: Generates a random 32-byte token (if omitted), prepares it,
 * and blinds it against the Authority's Blind RSA public key.
 */
export async function prepareAndBlindToken(
  authorityPublicKey: CryptoKey,
  token?: Uint8Array
): Promise<BlindedTokenBundle> {
  const suite = getBlindRsaSuite();
  const rawToken = token ?? generateRandomTokenBytes(32);
  const preparedMsg = suite.prepare(rawToken);
  const { blindedMsg, inv } = await suite.blind(authorityPublicKey, preparedMsg);

  return {
    token: rawToken,
    preparedMsg,
    blindedMsg,
    inv,
  };
}

/**
 * Authority-side Step 3: Blind-signs a blinded token without ever seeing `preparedMsg`.
 */
export async function blindSignMessage(
  authorityPrivateKey: CryptoKey,
  blindedMsg: Uint8Array
): Promise<Uint8Array> {
  const suite = getBlindRsaSuite();
  return suite.blindSign(authorityPrivateKey, blindedMsg);
}

/**
 * Client-side Step 4: Unblinds the Authority's blind signature locally using `inv`.
 */
export async function finalizeBlindSignature(
  authorityPublicKey: CryptoKey,
  preparedMsg: Uint8Array,
  blindSig: Uint8Array,
  inv: Uint8Array
): Promise<Uint8Array> {
  const suite = getBlindRsaSuite();
  return suite.finalize(authorityPublicKey, preparedMsg, blindSig, inv);
}

/**
 * Ballot-Box-side Step 6: Verifies an unblinded RFC 9474 signature against `preparedMsg`.
 */
export async function verifyBlindSignature(
  authorityPublicKey: CryptoKey,
  signature: Uint8Array,
  preparedMsg: Uint8Array
): Promise<boolean> {
  try {
    const suite = getBlindRsaSuite();
    return await suite.verify(authorityPublicKey, signature, preparedMsg);
  } catch {
    return false;
  }
}

/**
 * Computes the SHA-256 hex digest of `preparedMsg` used as `used_tokens.token_hash`.
 */
export async function computeTokenHash(
  preparedMsg: Uint8Array
): Promise<string> {
  return computeSha256Hex(preparedMsg);
}
