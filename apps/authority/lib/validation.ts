const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const BASE64_REGEX =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export function isValidUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_REGEX.test(value.trim());
}

export function isValidBlindedMessageBase64(value: unknown): value is string {
  if (typeof value !== "string") {
    return false;
  }
  const trimmed = value.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length % 4 !== 0 ||
    !BASE64_REGEX.test(trimmed)
  ) {
    return false;
  }
  const byteLength = Buffer.from(trimmed, "base64").length;
  // 2048-bit RSA blind message is 256 bytes (allow up to 512 bytes for 4096-bit).
  return byteLength >= 256 && byteLength <= 512;
}
