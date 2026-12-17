import config from 'js/_config/config';
import { aesEncrypt } from './crypto';

const encryptionKey = config.encryptionKey;

/**
 * Sets an encrypted value in localStorage
 * @param key - The storage key
 * @param value - The value to encrypt and store
 */

const setLocalStorage = (key: string, value: string | number | boolean | object): void => {
  const stringValue: string = typeof value === 'object' ? JSON.stringify(value) : String(value);
  const encryptedValue: string = aesEncrypt(stringValue, encryptionKey);
  window.localStorage.setItem(key, encryptedValue);
};

export default setLocalStorage;
