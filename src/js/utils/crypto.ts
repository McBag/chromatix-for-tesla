/**
 * Lightweight, zero-dependency implementations of:
 * - OpenSSL-compatible AES-256-CBC with MD5 EVP_BytesToKey (`Salted__` + Base64)
 * - Keccak-224 (matching crypto-js/sha3 `{ outputLength: 224 }`)
 *
 * Byte-for-byte wire-compatible with crypto-js so existing persisted tokens,
 * cookies, IndexedDB mirrors, and session keys continue to work seamlessly.
 */

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

// ======================================================================
// MD5 (RFC 1321) — used only for OpenSSL EVP_BytesToKey compatibility
// ======================================================================

const MD5_S = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 4,
  11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];
const MD5_K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0);

const md5 = (input: Uint8Array): Uint8Array => {
  const len = input.length;
  const padLen = ((len + 8) >> 6) * 64 + 64;
  const buf = new Uint8Array(padLen);
  buf.set(input);
  buf[len] = 0x80;
  const dv = new DataView(buf.buffer);
  dv.setUint32(padLen - 8, (len << 3) >>> 0, true);
  dv.setUint32(padLen - 4, (len >>> 29) >>> 0, true);

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;

  for (let offset = 0; offset < padLen; offset += 64) {
    let a = a0;
    let b = b0;
    let c = c0;
    let d = d0;
    for (let i = 0; i < 64; i++) {
      let f: number;
      let g: number;
      if (i < 16) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (i < 32) {
        f = (d & b) | (~d & c);
        g = (5 * i + 1) & 15;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g = (3 * i + 5) & 15;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) & 15;
      }
      const m = dv.getUint32(offset + g * 4, true);
      const sum = (a + f + MD5_K[i] + m) >>> 0;
      const rot = (sum << MD5_S[i]) | (sum >>> (32 - MD5_S[i]));
      a = d;
      d = c;
      c = b;
      b = (b + rot) >>> 0;
    }
    a0 = (a0 + a) >>> 0;
    b0 = (b0 + b) >>> 0;
    c0 = (c0 + c) >>> 0;
    d0 = (d0 + d) >>> 0;
  }

  const out = new Uint8Array(16);
  const odv = new DataView(out.buffer);
  odv.setUint32(0, a0, true);
  odv.setUint32(4, b0, true);
  odv.setUint32(8, c0, true);
  odv.setUint32(12, d0, true);
  return out;
};

const evpBytesToKey = (passphrase: Uint8Array, salt: Uint8Array): { key: Uint8Array; iv: Uint8Array } => {
  const derived = new Uint8Array(48);
  let prev: Uint8Array = new Uint8Array(0);
  for (let offset = 0; offset < 48; offset += 16) {
    const chunk = new Uint8Array(prev.length + passphrase.length + salt.length);
    chunk.set(prev, 0);
    chunk.set(passphrase, prev.length);
    chunk.set(salt, prev.length + passphrase.length);
    prev = md5(chunk);
    derived.set(prev, offset);
  }
  return { key: derived.subarray(0, 32), iv: derived.subarray(32, 48) };
};

// ======================================================================
// AES-256-CBC (FIPS 197)
// ======================================================================

const SBOX = new Uint8Array(256);
const INV_SBOX = new Uint8Array(256);
{
  // Build AES S-box & inverse S-box via GF(2^8) generator 3
  let p = 1;
  let q = 1;
  SBOX[0] = 0x63;
  INV_SBOX[0x63] = 0;
  do {
    p = p ^ (p << 1) ^ (p & 0x80 ? 0x1b : 0);
    p &= 0xff;
    q ^= q << 1;
    q ^= q << 2;
    q ^= q << 4;
    q ^= q & 0x80 ? 0x09 : 0;
    q &= 0xff;
    const xformed =
      q ^ ((q << 1) | (q >>> 7)) ^ ((q << 2) | (q >>> 6)) ^ ((q << 3) | (q >>> 5)) ^ ((q << 4) | (q >>> 4)) ^ 0x63;
    const s = xformed & 0xff;
    SBOX[p] = s;
    INV_SBOX[s] = p;
  } while (p !== 1);
}

const xtime = (x: number): number => ((x << 1) ^ (x & 0x80 ? 0x1b : 0)) & 0xff;
const gmul = (a: number, b: number): number => {
  let p = 0;
  for (let i = 0; i < 8; i++) {
    if (b & 1) p ^= a;
    a = xtime(a);
    b >>>= 1;
  }
  return p;
};

const expandKey256 = (key: Uint8Array): Uint8Array => {
  const rk = new Uint8Array(240);
  rk.set(key);
  let rcon = 1;
  for (let i = 32; i < 240; i += 4) {
    let t0 = rk[i - 4];
    let t1 = rk[i - 3];
    let t2 = rk[i - 2];
    let t3 = rk[i - 1];
    if (i % 32 === 0) {
      const tmp = SBOX[t0];
      t0 = SBOX[t1] ^ rcon;
      t1 = SBOX[t2];
      t2 = SBOX[t3];
      t3 = tmp;
      rcon = xtime(rcon);
    } else if (i % 32 === 16) {
      t0 = SBOX[t0];
      t1 = SBOX[t1];
      t2 = SBOX[t2];
      t3 = SBOX[t3];
    }
    rk[i] = rk[i - 32] ^ t0;
    rk[i + 1] = rk[i - 31] ^ t1;
    rk[i + 2] = rk[i - 30] ^ t2;
    rk[i + 3] = rk[i - 29] ^ t3;
  }
  return rk;
};

const addRoundKey = (s: Uint8Array, rk: Uint8Array, round: number): void => {
  const off = round * 16;
  for (let i = 0; i < 16; i++) s[i] ^= rk[off + i];
};

const encryptBlock = (block: Uint8Array, rk: Uint8Array): void => {
  addRoundKey(block, rk, 0);
  for (let round = 1; round <= 14; round++) {
    for (let i = 0; i < 16; i++) block[i] = SBOX[block[i]];
    // ShiftRows
    let t = block[1];
    block[1] = block[5];
    block[5] = block[9];
    block[9] = block[13];
    block[13] = t;
    t = block[2];
    block[2] = block[10];
    block[10] = t;
    t = block[6];
    block[6] = block[14];
    block[14] = t;
    t = block[15];
    block[15] = block[11];
    block[11] = block[7];
    block[7] = block[3];
    block[3] = t;
    if (round < 14) {
      for (let c = 0; c < 16; c += 4) {
        const a0 = block[c];
        const a1 = block[c + 1];
        const a2 = block[c + 2];
        const a3 = block[c + 3];
        const u = a0 ^ a1 ^ a2 ^ a3;
        block[c] = a0 ^ u ^ xtime(a0 ^ a1);
        block[c + 1] = a1 ^ u ^ xtime(a1 ^ a2);
        block[c + 2] = a2 ^ u ^ xtime(a2 ^ a3);
        block[c + 3] = a3 ^ u ^ xtime(a3 ^ a0);
      }
    }
    addRoundKey(block, rk, round);
  }
};

const decryptBlock = (block: Uint8Array, rk: Uint8Array): void => {
  addRoundKey(block, rk, 14);
  for (let round = 13; round >= 0; round--) {
    // InvShiftRows
    let t = block[13];
    block[13] = block[9];
    block[9] = block[5];
    block[5] = block[1];
    block[1] = t;
    t = block[2];
    block[2] = block[10];
    block[10] = t;
    t = block[6];
    block[6] = block[14];
    block[14] = t;
    t = block[3];
    block[3] = block[7];
    block[7] = block[11];
    block[11] = block[15];
    block[15] = t;
    for (let i = 0; i < 16; i++) block[i] = INV_SBOX[block[i]];
    addRoundKey(block, rk, round);
    if (round > 0) {
      for (let c = 0; c < 16; c += 4) {
        const a0 = block[c];
        const a1 = block[c + 1];
        const a2 = block[c + 2];
        const a3 = block[c + 3];
        block[c] = gmul(a0, 14) ^ gmul(a1, 11) ^ gmul(a2, 13) ^ gmul(a3, 9);
        block[c + 1] = gmul(a0, 9) ^ gmul(a1, 14) ^ gmul(a2, 11) ^ gmul(a3, 13);
        block[c + 2] = gmul(a0, 13) ^ gmul(a1, 9) ^ gmul(a2, 14) ^ gmul(a3, 11);
        block[c + 3] = gmul(a0, 11) ^ gmul(a1, 13) ^ gmul(a2, 9) ^ gmul(a3, 14);
      }
    }
  }
};

const SALTED = new Uint8Array([0x53, 0x61, 0x6c, 0x74, 0x65, 0x64, 0x5f, 0x5f]); // "Salted__"

const bytesToBase64 = (bytes: Uint8Array): string => {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
};

const base64ToBytes = (b64: string): Uint8Array | null => {
  try {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
};

/** Encrypts a UTF-8 string using OpenSSL-salted AES-256-CBC (compatible with crypto-js/aes). */
export const aesEncrypt = (plaintext: string, passphrase: string): string => {
  const salt = new Uint8Array(8);
  crypto.getRandomValues(salt);
  const { key, iv } = evpBytesToKey(textEncoder.encode(passphrase), salt);
  const rk = expandKey256(key);

  const plain = textEncoder.encode(plaintext);
  const pad = 16 - (plain.length % 16);
  const padded = new Uint8Array(plain.length + pad);
  padded.set(plain);
  padded.fill(pad, plain.length);

  const out = new Uint8Array(16 + padded.length);
  out.set(SALTED, 0);
  out.set(salt, 8);

  let prev = iv;
  for (let off = 0; off < padded.length; off += 16) {
    const block = padded.subarray(off, off + 16);
    for (let i = 0; i < 16; i++) block[i] ^= prev[i];
    encryptBlock(block, rk);
    out.set(block, 16 + off);
    prev = block;
  }

  return bytesToBase64(out);
};

/** Decrypts an OpenSSL-salted AES-256-CBC Base64 string (compatible with crypto-js/aes). */
export const aesDecrypt = (ciphertext: string, passphrase: string): string | null => {
  const raw = base64ToBytes(ciphertext);
  if (!raw || raw.length < 32 || (raw.length - 16) % 16 !== 0) return null;
  for (let i = 0; i < 8; i++) {
    if (raw[i] !== SALTED[i]) return null;
  }

  const salt = raw.subarray(8, 16);
  const data = raw.subarray(16);
  const { key, iv } = evpBytesToKey(textEncoder.encode(passphrase), salt);
  const rk = expandKey256(key);

  const out = new Uint8Array(data.length);
  let prev = iv;
  for (let off = 0; off < data.length; off += 16) {
    const block = new Uint8Array(data.subarray(off, off + 16));
    decryptBlock(block, rk);
    for (let i = 0; i < 16; i++) block[i] ^= prev[i];
    out.set(block, off);
    prev = data.subarray(off, off + 16);
  }

  const pad = out[out.length - 1];
  if (pad < 1 || pad > 16 || pad > out.length) return null;
  for (let i = out.length - pad; i < out.length; i++) {
    if (out[i] !== pad) return null;
  }

  try {
    return textDecoder.decode(out.subarray(0, out.length - pad));
  } catch {
    return null;
  }
};

// ======================================================================
// Keccak-224 (matches crypto-js/sha3 with { outputLength: 224 })
// ======================================================================

const MASK64 = 0xffffffffffffffffn;
const rotl64 = (x: bigint, n: number): bigint => (n === 0 ? x : ((x << BigInt(n)) | (x >> BigInt(64 - n))) & MASK64);

const KECCAK_ROTC = [1, 3, 6, 10, 15, 21, 28, 36, 45, 55, 2, 14, 27, 41, 56, 8, 25, 43, 62, 18, 39, 61, 20, 44];
const KECCAK_PILN = [10, 7, 11, 17, 18, 3, 5, 16, 8, 21, 24, 4, 15, 23, 19, 13, 12, 2, 20, 14, 22, 9, 6, 1];
const KECCAK_RC = [
  0x0000000000000001n,
  0x0000000000008082n,
  0x800000000000808an,
  0x8000000080008000n,
  0x000000000000808bn,
  0x0000000080000001n,
  0x8000000080008081n,
  0x8000000000008009n,
  0x000000000000008an,
  0x0000000000000088n,
  0x0000000080008009n,
  0x000000008000000an,
  0x000000008000808bn,
  0x800000000000008bn,
  0x8000000000008089n,
  0x8000000000008003n,
  0x8000000000008002n,
  0x8000000000000080n,
  0x000000000000800an,
  0x800000008000000an,
  0x8000000080008081n,
  0x8000000000008080n,
  0x0000000080000001n,
  0x8000000080008008n,
];

const keccakF1600 = (st: BigUint64Array): void => {
  const bc = new BigUint64Array(5);
  for (let round = 0; round < 24; round++) {
    // Theta
    for (let i = 0; i < 5; i++) bc[i] = st[i] ^ st[i + 5] ^ st[i + 10] ^ st[i + 15] ^ st[i + 20];
    for (let i = 0; i < 5; i++) {
      const t = bc[(i + 4) % 5] ^ rotl64(bc[(i + 1) % 5], 1);
      for (let j = 0; j < 25; j += 5) st[j + i] = (st[j + i] ^ t) & MASK64;
    }
    // Rho & Pi
    let t = st[1];
    for (let i = 0; i < 24; i++) {
      const j = KECCAK_PILN[i];
      const next = st[j];
      st[j] = rotl64(t, KECCAK_ROTC[i]);
      t = next;
    }
    // Chi
    for (let j = 0; j < 25; j += 5) {
      for (let i = 0; i < 5; i++) bc[i] = st[j + i];
      for (let i = 0; i < 5; i++) st[j + i] = (bc[i] ^ (~bc[(i + 1) % 5] & bc[(i + 2) % 5])) & MASK64;
    }
    // Iota
    st[0] ^= KECCAK_RC[round];
  }
};

/** Computes a lowercase hex Keccak-224 digest (identical to crypto-js/sha3 `{ outputLength: 224 }`). */
export const keccak224 = (input: string): string => {
  const bytes = textEncoder.encode(input);
  const rate = 144; // (1600 - 2 * 224) / 8
  const st = new BigUint64Array(25);
  const block = new Uint8Array(rate);

  let off = 0;
  while (bytes.length - off >= rate) {
    for (let i = 0; i < rate; i += 8) {
      let lane = 0n;
      for (let b = 0; b < 8; b++) lane |= BigInt(bytes[off + i + b]) << BigInt(b * 8);
      st[i >> 3] ^= lane;
    }
    keccakF1600(st);
    off += rate;
  }

  const rem = bytes.length - off;
  block.set(bytes.subarray(off));
  block[rem] = 0x01; // Original Keccak padding (crypto-js/sha3)
  block[rate - 1] |= 0x80;
  for (let i = 0; i < rate; i += 8) {
    let lane = 0n;
    for (let b = 0; b < 8; b++) lane |= BigInt(block[i + b]) << BigInt(b * 8);
    st[i >> 3] ^= lane;
  }
  keccakF1600(st);

  // Extract 28 bytes (224 bits)
  let hex = '';
  for (let i = 0; i < 28; i++) {
    const lane = st[i >> 3];
    const byte = Number((lane >> BigInt((i & 7) * 8)) & 0xffn);
    hex += byte.toString(16).padStart(2, '0');
  }
  return hex;
};
