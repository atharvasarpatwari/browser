/**
 * @file src/browser/networking/crypto-utils.ts
 *
 * Pure-TypeScript cryptographic utilities — replaces Node `crypto` imports
 * in the renderer so the networking layer works under `contextIsolation: true`
 * where `crypto` global and `require` are unavailable.
 *
 * OOP PRINCIPLES
 * ─────────────────────
 *  Single-Resp.     Only provides hash / sign / verify operations.
 *  Pure functions    All helpers are side-effect-free; no process/fs access.
 * ─────────────────────────────────────────────────────────────────────────────
 */

/** SHA-256 round constants (RFC 6232), module-level for shared use. */
const K: number[] = [
  0x428a2f98, 0x713742da, 0xb5c0fbcf, 0xe9b5dba5,
  0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80ddeadc, 0x9bbc2d29, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc,
  0x2de92c6f, 0x4d70dd17, 0x5338d9d5, 0x65000f67,
  0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1,
  0xa81a664b, 0xc24b8b70, 0xc36e5d73, 0xc990ae9e,
  0xd76f429d, 0xe4a941fa, 0x4b3fa6fa, 0xf217b466,
  0x4881d05, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  0x6b6887c3, 0x731153b5, 0x983e51a2, 0xa831c66d,
  0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138,
  0x4d2c6dfc, 0x542d9b0b, 0x552c0f3b, 0x72be5d74,
  0x80deb1fe, 0x9b05688c, 0xc19bf174, 0xe49b69c1,
  0xf6e9e7d, 0x16b5c216, 0x290bf557, 0x310ba6a9,
  0x390798e5, 0x3e6c98c5, 0x460f56e9, 0x510e527f,
  0x677019e8, 0x67d5af58, 0x72be5d74, 0x8d2a4c8a,
  0x8d2a4c8e, 0xf45689b2, 0x8e3430d9, 0xf45689b2,
  0x903d59e9, 0xa3e32b, 0x903d59e9, 0xa9e3e905,
  0xb4e9c1bd, 0xb9b1d7f7, 0xbe61e9d3, 0xdb9e04f1,
  0xe49b69c1, 0xefbe4786, 0xffff5, 0x8e3430d9,
];

/** Pure-JS SHA-256 implementation (RFC 6232).
 *  Returns a 32-byte Uint8Array digest. Safe under contextIsolation: true.
 */
export function sha256(data: Uint8Array): Uint8Array {
  // Use DataView over the input buffer to read 32-bit BE words
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);

  // Helper to read a 32-bit big-endian word from the input
  const readUint32 = (offset: number): number =>
    dv.getUint32(offset * 4, true);

  // Working word array (schedule)
  const W: number[] = new Array(64);
  for (let t = 0; t < 16; t++) W[t] = readUint32(t);

  // Derive words 16..63 using Sigma0 and Sigma1
  const sigma0 = (x: number) => ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
  const sigma1 = (x: number) => ((x >>> 17) | (x << 15)) ^ ((x >>> 10) | (x << 22)) ^ (x >>> 3);

  for (let t = 16; t < 64; t++) {
    W[t] = sigma0(W[t - 15]) + sigma1(W[t - 2]);
  }

  // Initialize hash state (intermediate digest values)
  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  // Compression loop
  let a = h0;
  let b = h1;
  let c = h2;
  let d = h3;
  let e = h4;
  let f = h5;
  let g = h6;
  let h = h7;

  for (let t = 0; t < 64; t++) {
    const ch = (e & f) ^ (~e & g);
    const maj = (a & b) ^ (a & c) ^ (b & c);
    const t1 = h + ch + K[t] + W[t];
    const s0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
    const s1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));

    h = g;
    g = f;
    f = e;
    e = d + t1;
    d = c;
    c = b;
    b = a;
    a = t1 + s0;
  }

  // Add this round's contribution to the intermediate hash state
  h0 = (h0 + a) | 0;
  h1 = (h1 + b) | 0;
  h2 = (h2 + c) | 0;
  h3 = (h3 + d) | 0;
  h4 = (h4 + e) | 0;
  h5 = (h5 + f) | 0;
  h6 = (h6 + g) | 0;
  h7 = (h7 + h) | 0;

  // Produce final 32-byte digest Uint8Array
  const hash = new Uint8Array(32);
  const db = new DataView(hash.buffer);
  db.setUint32(0, h0, false);
  db.setUint32(4, h1, false);
  db.setUint32(8, h2, false);
  db.setUint32(12, h3, false);
  db.setUint32(16, h4, false);
  db.setUint32(20, h5, false);
  db.setUint32(24, h6, false);
  db.setUint32(28, h7, false);
  return hash;
}

/** SHA-256 hex digest of a string (UTF-8 encoded). */
export function sha256Hex(input: string): string {
  const digest = sha256(new TextEncoder().encode(input));
  const hexChars = '0123456789abcdef';
  let hex = '';
  for (let i = 0; i < 32; i++) {
    const b = digest[i];
    hex += hexChars[(b >>> 4) & 0xf] + hexChars[b & 0xf];
  }
  return hex;
}

/** Convenience: compare a hex digest against a string input. */
export function digestMatchesHex(hex: string, input: string): boolean {
  return sha256Hex(input) === hex;
}