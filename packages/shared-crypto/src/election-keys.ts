import crypto from "node:crypto";
import { combine, split } from "shamir-secret-sharing";

const KEY_ENCRYPTION_VERSION = "v1";
const AES_ALGORITHM = "aes-256-gcm";
const AES_KEY_LENGTH_BYTES = 32;
const IV_LENGTH_BYTES = 12;

export const DEFAULT_THRESHOLD_K = 3;
export const DEFAULT_TOTAL_SHARES_N = 5;

const HEX_REGEX = /^[0-9a-f]+$/i;

export interface GeneratedElectionKeyPair {
  publicKeyPem: string;
  privateKeyPem: string;
}

export interface TrusteeSharePayload {
  electionId: string;
  trusteeIndex: number;
  shareHex: string;
}

export interface EncryptedKeyWithShares {
  encryptedPrivateKey: string;
  keyIv: string;
  keyAuthTag: string;
  thresholdK: number;
  totalSharesN: number;
  sharesHex: string[];
}

function getMasterEncryptionKey(secret?: string): Buffer {
  const rawSecret = secret ?? process.env.ELECTION_KEY_ENCRYPTION_SECRET;
  if (!rawSecret || !/^[0-9a-fA-F]{64}$/.test(rawSecret)) {
    throw new Error(
      "ELECTION_KEY_ENCRYPTION_SECRET must be a 64-character hexadecimal string (32 bytes for AES-256-GCM)."
    );
  }
  return Buffer.from(rawSecret, "hex");
}

/**
 * Encrypts an election private key PEM string using AES-256-GCM.
 */
export function encryptElectionPrivateKey(
  privateKeyPem: string,
  encryptionSecret?: string
): string {
  const key = getMasterEncryptionKey(encryptionSecret);
  const iv = crypto.randomBytes(IV_LENGTH_BYTES);
  const cipher = crypto.createCipheriv(AES_ALGORITHM, key, iv);

  const encrypted = Buffer.concat([
    cipher.update(privateKeyPem, "utf8"),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();

  return [
    KEY_ENCRYPTION_VERSION,
    iv.toString("hex"),
    authTag.toString("hex"),
    encrypted.toString("base64"),
  ].join(":");
}

/**
 * Decrypts an AES-256-GCM encrypted election private key PEM string.
 * Intended strictly for post-CLOSED tallying operations.
 */
export function decryptElectionPrivateKey(
  privateKeyEncrypted: string,
  encryptionSecret?: string
): string {
  const parts = privateKeyEncrypted.split(":");
  if (parts.length !== 4 || parts[0] !== KEY_ENCRYPTION_VERSION) {
    throw new Error("Unsupported or malformed encrypted private key payload.");
  }

  const [, ivHex, authTagHex, ciphertextB64] = parts;
  const key = getMasterEncryptionKey(encryptionSecret);
  const iv = Buffer.from(ivHex, "hex");
  const authTag = Buffer.from(authTagHex, "hex");
  const ciphertext = Buffer.from(ciphertextB64, "base64");

  const decipher = crypto.createDecipheriv(AES_ALGORITHM, key, iv);
  decipher.setAuthTag(authTag);

  const decrypted = Buffer.concat([
    decipher.update(ciphertext),
    decipher.final(),
  ]);

  return decrypted.toString("utf8");
}

/**
 * Generates an independent 2048-bit RSA keypair for a single election.
 * The `privateKeyPem` MUST NEVER be stored in plaintext; encrypt it with
 * `encryptAndSplitElectionPrivateKey` and discard the raw key immediately.
 */
export function generateElectionKeyPair(): GeneratedElectionKeyPair {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: {
      type: "spki",
      format: "pem",
    },
    privateKeyEncoding: {
      type: "pkcs8",
      format: "pem",
    },
  });

  return {
    publicKeyPem: publicKey,
    privateKeyPem: privateKey,
  };
}

/**
 * Encrypts an election RSA private key PEM with a random 32-byte AES-256-GCM key,
 * splits the AES key into `totalSharesN` Shamir shares with threshold `thresholdK`,
 * and zeroes raw secret buffers immediately in memory.
 */
export async function encryptAndSplitElectionPrivateKey(
  privateKeyPem: string,
  totalSharesN: number = DEFAULT_TOTAL_SHARES_N,
  thresholdK: number = DEFAULT_THRESHOLD_K
): Promise<EncryptedKeyWithShares> {
  if (
    !Number.isInteger(thresholdK) ||
    !Number.isInteger(totalSharesN) ||
    thresholdK < 2 ||
    totalSharesN < thresholdK ||
    totalSharesN > 255
  ) {
    throw new Error(
      "Invalid Shamir threshold parameters: require integers with 2 <= thresholdK <= totalSharesN <= 255."
    );
  }

  const aesKey = crypto.randomBytes(AES_KEY_LENGTH_BYTES);
  const iv = crypto.randomBytes(IV_LENGTH_BYTES);
  const pemBuf = Buffer.from(privateKeyPem, "utf8");
  const secretBytes = new Uint8Array(aesKey);

  try {
    const cipher = crypto.createCipheriv(AES_ALGORITHM, aesKey, iv);
    const encrypted = Buffer.concat([cipher.update(pemBuf), cipher.final()]);
    const authTag = cipher.getAuthTag();

    const shares = await split(secretBytes, totalSharesN, thresholdK);
    const sharesHex: string[] = [];

    for (const share of shares) {
      sharesHex.push(Buffer.from(share).toString("hex"));
      share.fill(0);
    }

    return {
      encryptedPrivateKey: encrypted.toString("base64"),
      keyIv: iv.toString("hex"),
      keyAuthTag: authTag.toString("hex"),
      thresholdK,
      totalSharesN,
      sharesHex,
    };
  } finally {
    aesKey.fill(0);
    secretBytes.fill(0);
    pemBuf.fill(0);
  }
}

/**
 * Reconstructs the 32-byte AES-256-GCM key from Shamir trustee shares in RAM,
 * authenticates and decrypts the election RSA private key PEM, and zeroes all
 * intermediate key/share buffers immediately.
 *
 * Returns a mutable UTF-8 Buffer so the caller can zero it (`buf.fill(0)`) right
 * after decrypting ballots.
 */
export async function reconstructAndDecryptElectionPrivateKey(params: {
  encryptedPrivateKey: string;
  keyIv: string;
  keyAuthTag: string;
  sharesHex: string[];
}): Promise<Buffer> {
  if (!Array.isArray(params.sharesHex) || params.sharesHex.length < 2) {
    throw new Error("At least 2 distinct trustee shares are required.");
  }

  const shareArrays: Uint8Array[] = params.sharesHex.map((rawHex) => {
    const trimmed = typeof rawHex === "string" ? rawHex.trim() : "";
    if (
      trimmed.length === 0 ||
      trimmed.length % 2 !== 0 ||
      !HEX_REGEX.test(trimmed)
    ) {
      throw new Error("Invalid hexadecimal trustee share.");
    }
    return new Uint8Array(Buffer.from(trimmed, "hex"));
  });

  let reconstructed: Uint8Array | null = null;
  let aesKeyBuf: Buffer | null = null;

  try {
    reconstructed = await combine(shareArrays);
    if (reconstructed.length !== AES_KEY_LENGTH_BYTES) {
      throw new Error("Invalid reconstructed AES key length.");
    }

    aesKeyBuf = Buffer.from(reconstructed);
    const iv = Buffer.from(params.keyIv.trim(), "hex");
    const authTag = Buffer.from(params.keyAuthTag.trim(), "hex");
    const ciphertext = Buffer.from(params.encryptedPrivateKey.trim(), "base64");

    const decipher = crypto.createDecipheriv(AES_ALGORITHM, aesKeyBuf, iv);
    decipher.setAuthTag(authTag);

    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } finally {
    for (const share of shareArrays) {
      share.fill(0);
    }
    if (reconstructed) {
      reconstructed.fill(0);
    }
    if (aesKeyBuf) {
      aesKeyBuf.fill(0);
    }
  }
}
