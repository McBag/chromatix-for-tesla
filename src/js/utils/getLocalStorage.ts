import config from 'js/_config/config';
import { aesDecrypt } from './crypto';

const encryptionKey = config.encryptionKey;

/**
 * Gets and decrypts a value from localStorage
 * @param key - The storage key to retrieve
 * @returns The decrypted value as a string, or null if not found
 */

const getLocalStorage = (key: string): string | null => {
  const encryptedValue: string | null = window.localStorage.getItem(key);
  if (!encryptedValue) {
    return null;
  }

  return aesDecrypt(encryptedValue, encryptionKey) ?? '';
};

export default getLocalStorage;
