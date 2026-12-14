import crypto from "node:crypto";

const KEY_ENCRYPTION_VERSION = "v1";
const AES_ALGORITHM = "aes-256-gcm";
const IV_LENGTH_BYTES = 12;

export interface GeneratedElectionKeyPair {
  publicKeyPem: string;
  privateKeyEncrypted: string;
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
 * Generates an independent 2048-bit RSA keypair for a single election,
 * returning the plaintext public key PEM and AES-256-GCM encrypted private key.
 */
export function generateElectionKeyPair(
  encryptionSecret?: string
): GeneratedElectionKeyPair {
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
    privateKeyEncrypted: encryptElectionPrivateKey(privateKey, encryptionSecret),
  };
}
