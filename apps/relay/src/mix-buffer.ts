import crypto from "node:crypto";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RECEIPT_HASH_REGEX = /^[0-9a-f]{64}$/;
const BASE64_REGEX =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

const MIN_PREPARED_MSG_BYTES = 32;
const MAX_PREPARED_MSG_BYTES = 256;
const MIN_SIGNATURE_BYTES = 256;
const MAX_SIGNATURE_BYTES = 512;
const MIN_ENCRYPTED_VOTE_BYTES = 256;
const MAX_ENCRYPTED_VOTE_BYTES = 512;

export interface SanitizedBallotPayload {
  electionId: string;
  preparedMsg: string;
  signature: string;
  encryptedVote: string;
  receiptHash: string;
}

function isValidBase64Bytes(
  value: string,
  minBytes: number,
  maxBytes: number
): boolean {
  if (value.length === 0 || value.length % 4 !== 0 || !BASE64_REGEX.test(value)) {
    return false;
  }
  const decodedLength = Buffer.from(value, "base64").length;
  return decodedLength >= minBytes && decodedLength <= maxBytes;
}

function computeSha256Hex(input: string): string {
  return crypto.createHash("sha256").update(input, "utf8").digest("hex");
}

/**
 * Validates and sanitizes an incoming relay ballot payload down to strictly
 * the 5 protocol fields, silently discarding any extraneous client properties.
 */
export function validateAndSanitizeBallotPayload(
  raw: unknown
):
  | { valid: true; payload: SanitizedBallotPayload }
  | { valid: false; error: string } {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return { valid: false, error: "Invalid JSON ballot payload." };
  }

  const record = raw as Record<string, unknown>;
  const electionId =
    typeof record.electionId === "string" ? record.electionId.trim() : "";
  const preparedMsg =
    typeof record.preparedMsg === "string" ? record.preparedMsg.trim() : "";
  const signature =
    typeof record.signature === "string" ? record.signature.trim() : "";
  const encryptedVote =
    typeof record.encryptedVote === "string" ? record.encryptedVote.trim() : "";
  const receiptHash =
    typeof record.receiptHash === "string"
      ? record.receiptHash.trim().toLowerCase()
      : "";

  if (!UUID_REGEX.test(electionId)) {
    return { valid: false, error: "Invalid election identifier." };
  }

  if (
    !isValidBase64Bytes(
      preparedMsg,
      MIN_PREPARED_MSG_BYTES,
      MAX_PREPARED_MSG_BYTES
    )
  ) {
    return { valid: false, error: "Invalid preparedMsg token payload." };
  }

  if (
    !isValidBase64Bytes(signature, MIN_SIGNATURE_BYTES, MAX_SIGNATURE_BYTES)
  ) {
    return { valid: false, error: "Invalid blind signature payload." };
  }

  if (
    !isValidBase64Bytes(
      encryptedVote,
      MIN_ENCRYPTED_VOTE_BYTES,
      MAX_ENCRYPTED_VOTE_BYTES
    )
  ) {
    return { valid: false, error: "Invalid encrypted ballot payload." };
  }

  if (!RECEIPT_HASH_REGEX.test(receiptHash)) {
    return { valid: false, error: "Invalid SHA-256 receiptHash format." };
  }

  const expectedReceiptHash = computeSha256Hex(encryptedVote);
  if (receiptHash !== expectedReceiptHash) {
    return {
      valid: false,
      error: "receiptHash does not match SHA-256(encryptedVote).",
    };
  }

  return {
    valid: true,
    payload: {
      electionId,
      preparedMsg,
      signature,
      encryptedVote,
      receiptHash,
    },
  };
}

/**
 * Cryptographically secure in-place Fisher-Yates shuffle using crypto.randomInt.
 */
export function secureShuffleInPlace<T>(items: T[]): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    const tmp = items[i];
    items[i] = items[j];
    items[j] = tmp;
  }
  return items;
}

export interface MixBatchBufferOptions {
  ballotBoxUrl: string;
  batchIntervalMs: number;
  relayNodeId?: string;
  fetchImpl?: typeof fetch;
}

export interface MixFlushResult {
  flushedCount: number;
  succeededCount: number;
  failedCount: number;
}

/**
 * Stateless in-memory mix/batch buffer.
 * Holds sanitized encrypted ballots until the next batch interval, shuffles them
 * using crypto.randomInt Fisher-Yates, and forwards each ballot to Ballot Box
 * with clean standardized headers only.
 */
export class MixBatchBuffer {
  private buffer: SanitizedBallotPayload[] = [];
  private timer: NodeJS.Timeout | null = null;
  private flushing = false;
  private readonly ballotBoxCastUrl: string;
  private readonly batchIntervalMs: number;
  private readonly relayNodeId: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: MixBatchBufferOptions) {
    this.ballotBoxCastUrl = `${options.ballotBoxUrl.replace(/\/+$/, "")}/api/cast`;
    this.batchIntervalMs = options.batchIntervalMs;
    this.relayNodeId = options.relayNodeId ?? "mix-relay-1";
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  }

  enqueue(payload: SanitizedBallotPayload): number {
    this.buffer.push({
      electionId: payload.electionId,
      preparedMsg: payload.preparedMsg,
      signature: payload.signature,
      encryptedVote: payload.encryptedVote,
      receiptHash: payload.receiptHash,
    });
    return this.buffer.length;
  }

  getQueuedCount(): number {
    return this.buffer.length;
  }

  getBatchIntervalMs(): number {
    return this.batchIntervalMs;
  }

  async flushBatch(): Promise<MixFlushResult> {
    if (this.flushing || this.buffer.length === 0) {
      return { flushedCount: 0, succeededCount: 0, failedCount: 0 };
    }

    this.flushing = true;
    let succeededCount = 0;
    let failedCount = 0;

    try {
      const batch = this.buffer.splice(0, this.buffer.length);
      secureShuffleInPlace(batch);

      for (const ballot of batch) {
        try {
          const response = await this.fetchImpl(this.ballotBoxCastUrl, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-Relay-Node": this.relayNodeId,
            },
            body: JSON.stringify(ballot),
          });

          if (response.status >= 500) {
            // Re-queue transient upstream failures for the next mix batch.
            this.buffer.push(ballot);
            failedCount += 1;
          } else {
            succeededCount += 1;
          }
        } catch {
          // Re-queue transient network errors without logging ballot contents or IPs.
          this.buffer.push(ballot);
          failedCount += 1;
        }
      }

      return {
        flushedCount: batch.length,
        succeededCount,
        failedCount,
      };
    } finally {
      this.flushing = false;
    }
  }

  start(): void {
    if (this.timer !== null) {
      return;
    }
    this.timer = setInterval(() => {
      void this.flushBatch();
    }, this.batchIntervalMs);
  }

  stop(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
