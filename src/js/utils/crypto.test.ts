// Tests generated using AI

import { aesDecrypt, aesEncrypt, keccak224 } from './crypto';

describe('Testing "crypto" compatibility with crypto-js', () => {
  test('keccak224 matches crypto-js/sha3 (outputLength: 224) reference vectors', () => {
    expect(keccak224('music12345')).toBe('31032b13ab2d9ffebdf896f03b59a725e61d19b96eaade88d740b5b5');
    expect(keccak224('music')).toBe('ebf95029150b5a245f8cea49d493cb52d200f4d8a8e2cea6b364c553');
    expect(keccak224('')).toBe('f71837502ba8e10837bdd8d365adb85591895602fc552b48b7390abd');
  });

  test('aesDecrypt decrypts existing crypto-js/aes ciphertexts byte-for-byte', () => {
    expect(aesDecrypt('U2FsdGVkX19bEEqmZ20h0owZphRicwmjiqbCguAjxBU=', 'secret-key')).toBe('hello world');
    expect(aesDecrypt('U2FsdGVkX18ePsdiVZEApeh5kjl+4rNajL03Z7/JmdIINTMs2J7DBHBOaFyjKMG0', 'secret-key')).toBe(
      'Ümlaut 🎵 token'
    );
    expect(aesDecrypt('U2FsdGVkX1/XAgSuVtfiOh5VrGID0a5SgSm0TxREfoI=', 'secret-key')).toBe('');
  });

  test('aesEncrypt + aesDecrypt round-trips arbitrary UTF-8 strings and rejects bad ciphertext', () => {
    for (const value of ['', 'short', 'A longer token with Ümlauts & emoji 🚗🎶 '.repeat(5)]) {
      const ct = aesEncrypt(value, 'test-passphrase');
      expect(ct.startsWith('U2FsdGVkX1')).toBe(true);
      expect(aesDecrypt(ct, 'test-passphrase')).toBe(value);
      expect(aesDecrypt(ct, 'wrong-passphrase')).toBeNull();
    }
    expect(aesDecrypt('!@#$%^&*()', 'test-passphrase')).toBeNull();
  });
});
