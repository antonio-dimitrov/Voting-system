/**
 * Browser- and Node-safe base64, hex, and PEM encoding utilities.
 * Intentionally avoids `node:crypto` and `Buffer` requirements so client bundles remain clean.
 */

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  if (typeof globalThis.btoa === "function") {
    let binary = "";
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
      binary += String.fromCharCode(...slice);
    }
    return globalThis.btoa(binary);
  }
  return Buffer.from(bytes).toString("base64");
}

export function base64ToUint8Array(base64: string): Uint8Array {
  const normalized = base64.trim();
  if (typeof globalThis.atob === "function") {
    const binary = globalThis.atob(normalized);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }
  return Uint8Array.from(Buffer.from(normalized, "base64"));
}

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  return uint8ArrayToBase64(new Uint8Array(buffer));
}

export function uint8ArrayToArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export function uint8ArrayToHex(bytes: Uint8Array): string {
  let hex = "";
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

export function hexToUint8Array(hex: string): Uint8Array {
  const normalized = hex.trim().toLowerCase();
  if (normalized.length % 2 !== 0 || !/^[0-9a-f]*$/.test(normalized)) {
    throw new Error("Invalid hexadecimal string.");
  }
  const bytes = new Uint8Array(normalized.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(normalized.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

export function derBytesToPem(
  bytes: Uint8Array,
  label: "PUBLIC KEY" | "PRIVATE KEY"
): string {
  const base64Body = uint8ArrayToBase64(bytes);
  const lines: string[] = [];
  for (let i = 0; i < base64Body.length; i += 64) {
    lines.push(base64Body.slice(i, i + 64));
  }
  return `-----BEGIN ${label}-----\n${lines.join("\n")}\n-----END ${label}-----`;
}

export function pemToDerBytes(
  pem: string,
  label: "PUBLIC KEY" | "PRIVATE KEY"
): Uint8Array {
  const beginHeader = `-----BEGIN ${label}-----`;
  const endHeader = `-----END ${label}-----`;
  const normalized = pem.trim();
  if (!normalized.includes(beginHeader) || !normalized.includes(endHeader)) {
    throw new Error(`Invalid ${label} PEM format.`);
  }
  const base64Body = normalized
    .replace(new RegExp(beginHeader, "g"), "")
    .replace(new RegExp(endHeader, "g"), "")
    .replace(/\s+/g, "");
  if (!base64Body) {
    throw new Error(`Empty ${label} PEM body.`);
  }
  return base64ToUint8Array(base64Body);
}
