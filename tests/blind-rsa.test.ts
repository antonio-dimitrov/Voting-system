import { describe, expect, it } from "vitest";
import {
  base64ToUint8Array,
  uint8ArrayToBase64,
} from "@evoting/shared-crypto/base64";
import {
  BLIND_RSA_SUITE_NAME,
  blindSignMessage,
  computeTokenHash,
  finalizeBlindSignature,
  generateBlindRsaKeyPairPem,
  generateRandomTokenBytes,
  importBlindRsaPrivateKey,
  importBlindRsaPublicKey,
  prepareAndBlindToken,
  verifyBlindSignature,
} from "@evoting/shared-crypto/blind-rsa";
import {
  computeReceiptHash,
  encryptBallotChoice,
} from "@evoting/shared-crypto/rsa-oaep";
import { generateElectionKeyPair } from "@evoting/shared-crypto/election-keys";

describe("RFC 9474 RSA Blind Signatures (@cloudflare/blindrsa-ts)", () => {
  it("executes the full prepare -> blind -> blindSign -> finalize -> verify round-trip across PEM serialization", async () => {
    // Authority generates 2048-bit keypair and persists SPKI / PKCS#8 PEMs
    const generated = await generateBlindRsaKeyPairPem();
    expect(generated.suite).toBe(BLIND_RSA_SUITE_NAME);
    expect(generated.publicKeyPem).toContain("BEGIN PUBLIC KEY");
    expect(generated.privateKeyPem).toContain("BEGIN PRIVATE KEY");

    // Authority imports private key; Browser & Ballot Box import public key
    const authorityPriv = await importBlindRsaPrivateKey(generated.privateKeyPem);
    const publicKeyForClient = await importBlindRsaPublicKey(
      generated.publicKeyPem
    );
    const publicKeyForBallotBox = await importBlindRsaPublicKey(
      generated.publicKeyPem
    );

    // 1. Browser prepares & blinds a random 32-byte token
    const token = generateRandomTokenBytes(32);
    const { preparedMsg, blindedMsg, inv } = await prepareAndBlindToken(
      publicKeyForClient,
      token
    );
    expect(blindedMsg.byteLength).toBe(256); // 2048-bit modulus

    // Simulate JSON base64 transport to Authority
    const blindedMsgWire = base64ToUint8Array(uint8ArrayToBase64(blindedMsg));

    // 2. Authority blind-signs without seeing preparedMsg
    const blindSig = await blindSignMessage(authorityPriv, blindedMsgWire);
    expect(blindSig.byteLength).toBe(256);

    // Simulate JSON base64 transport back to Browser
    const blindSigWire = base64ToUint8Array(uint8ArrayToBase64(blindSig));

    // 3. Browser unblinds locally
    const signature = await finalizeBlindSignature(
      publicKeyForClient,
      preparedMsg,
      blindSigWire,
      inv
    );
    expect(signature.byteLength).toBe(256);

    // 4. Ballot Box verifies unblinded signature against preparedMsg
    const preparedMsgWire = base64ToUint8Array(uint8ArrayToBase64(preparedMsg));
    const signatureWire = base64ToUint8Array(uint8ArrayToBase64(signature));
    const isValid = await verifyBlindSignature(
      publicKeyForBallotBox,
      signatureWire,
      preparedMsgWire
    );
    expect(isValid).toBe(true);

    // 5. Reject tampered preparedMsg
    const tamperedMsg = new Uint8Array(preparedMsgWire);
    tamperedMsg[0] ^= 0xff;
    expect(
      await verifyBlindSignature(
        publicKeyForBallotBox,
        signatureWire,
        tamperedMsg
      )
    ).toBe(false);

    // 6. Reject signature verified under a different Authority public key
    const otherKey = await generateBlindRsaKeyPairPem();
    const wrongPub = await importBlindRsaPublicKey(otherKey.publicKeyPem);
    expect(
      await verifyBlindSignature(wrongPub, signatureWire, preparedMsgWire)
    ).toBe(false);

    // 7. Token hash is deterministic 64-char SHA-256 hex
    const hash1 = await computeTokenHash(preparedMsg);
    const hash2 = await computeTokenHash(preparedMsgWire);
    expect(hash1).toMatch(/^[0-9a-f]{64}$/);
    expect(hash1).toBe(hash2);
  });

  it("computes deterministic SHA-256 receiptHash over encrypted RSA-OAEP ballot payload", async () => {
    const { publicKeyPem } = generateElectionKeyPair();
    const { encryptedVote } = await encryptBallotChoice(
      publicKeyPem,
      "option-abc"
    );

    const r1 = await computeReceiptHash(encryptedVote);
    const r2 = await computeReceiptHash(encryptedVote);
    expect(r1).toMatch(/^[0-9a-f]{64}$/);
    expect(r1).toBe(r2);
  });
});
