import {
  BLIND_RSA_SUITE_NAME,
  generateBlindRsaKeyPairPem,
  importBlindRsaPrivateKey,
  importBlindRsaPublicKey,
} from "@evoting/shared-crypto/blind-rsa";
import { prisma } from "./prisma";

export interface ActiveBlindAuthorityKey {
  keyId: string;
  suite: string;
  publicKeyPem: string;
  publicKey: CryptoKey;
  privateKey: CryptoKey;
}

const DEFAULT_KEY_ID = "AUTH-BLIND-RSA-2026-V1";

const globalForBlindKey = globalThis as unknown as {
  evotingActiveBlindKey?: ActiveBlindAuthorityKey | null;
};

/**
 * Clears the in-memory cached Authority Blind RSA keypair (intended for tests/rotation).
 */
export function resetBlindKeyCache(): void {
  globalForBlindKey.evotingActiveBlindKey = null;
}

/**
 * Returns the active RFC 9474 Blind RSA signing keypair from `authority_keys`,
 * auto-generating and persisting a 2048-bit keypair if none exists yet.
 */
export async function getOrCreateActiveBlindKey(): Promise<ActiveBlindAuthorityKey> {
  if (globalForBlindKey.evotingActiveBlindKey) {
    return globalForBlindKey.evotingActiveBlindKey;
  }

  let record = await prisma.authorityKey.findFirst({
    where: { is_active: true, election_id: null },
    orderBy: { created_at: "desc" },
    select: {
      key_id: true,
      suite: true,
      public_key_pem: true,
      private_key_pem: true,
    },
  });

  if (!record) {
    const generated = await generateBlindRsaKeyPairPem();
    try {
      record = await prisma.authorityKey.create({
        data: {
          key_id: DEFAULT_KEY_ID,
          suite: BLIND_RSA_SUITE_NAME,
          public_key_pem: generated.publicKeyPem,
          private_key_pem: generated.privateKeyPem,
          is_active: true,
        },
        select: {
          key_id: true,
          suite: true,
          public_key_pem: true,
          private_key_pem: true,
        },
      });
    } catch {
      // Handle race condition if two requests initialize the key concurrently
      record = await prisma.authorityKey.findFirst({
        where: { is_active: true, election_id: null },
        orderBy: { created_at: "desc" },
        select: {
          key_id: true,
          suite: true,
          public_key_pem: true,
          private_key_pem: true,
        },
      });
      if (!record) {
        throw new Error("Failed to initialize Authority Blind RSA keypair.");
      }
    }
  }

  const [publicKey, privateKey] = await Promise.all([
    importBlindRsaPublicKey(record.public_key_pem),
    importBlindRsaPrivateKey(record.private_key_pem),
  ]);

  const resolved: ActiveBlindAuthorityKey = {
    keyId: record.key_id,
    suite: record.suite,
    publicKeyPem: record.public_key_pem,
    publicKey,
    privateKey,
  };

  globalForBlindKey.evotingActiveBlindKey = resolved;
  return resolved;
}
