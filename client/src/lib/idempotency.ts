/**
 * Retry token for appointment submissions.
 *
 * The browser generates one key per attempt and reuses it if the request has
 * to be sent again. The server stores it with a unique index, so a submit that
 * timed out on the primary and was retried against the backup — or a patient
 * double-tapping — is recorded once instead of twice.
 *
 * `crypto.randomUUID` needs a secure context; an old browser on plain HTTP
 * still gets a random RFC 4122 v4 value from `getRandomValues`, and the last
 * fallback keeps the function total rather than throwing mid-form.
 */

type CryptoLike = {
  randomUUID?: () => string;
  getRandomValues?: (array: Uint8Array) => Uint8Array;
};

export function newIdempotencyKey(cryptoLike?: CryptoLike): string {
  const source: CryptoLike | undefined =
    cryptoLike ?? (globalThis as { crypto?: CryptoLike }).crypto;

  if (typeof source?.randomUUID === "function") {
    return source.randomUUID();
  }

  const bytes = new Uint8Array(16);
  if (typeof source?.getRandomValues === "function") {
    source.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }

  // RFC 4122 version 4 layout: version nibble 4, variant bits 10xx.
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}
