import axios from 'js/services/http';

import config from 'js/_config/config';
import { readAuthValue, resetAuthStorageMemory, writeAuthValue } from './authStorage';
import { createLinkPin, getUserInfo, pollLinkPin, signInWithPassword, verifyToken } from './plexTools';

vi.mock('js/services/http', () => ({ default: { get: vi.fn(), post: vi.fn(), head: vi.fn() } }));

const mocked = axios as unknown as { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn> };

const httpError = (status?: number, data?: unknown, code?: string) => {
  const err = new Error('request failed') as Error & Record<string, unknown>;
  if (status) err.response = { status, data };
  if (code) err.code = code;
  return err;
};

describe('Plex login with code (plex.tv/link)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    resetAuthStorageMemory();
  });

  test('requests a short PIN (strong=false) with product and client identifier headers', async () => {
    mocked.post.mockResolvedValue({ data: { id: 42, code: 'ab12', expiresIn: 900 } });
    const pin = await createLinkPin();
    expect(pin).toEqual({ id: 42, code: 'AB12', expiresIn: 900 });
    const [url, body, opts] = mocked.post.mock.calls[0];
    expect(url).toBe('https://plex.tv/api/v2/pins');
    expect(body).toEqual({ strong: false });
    expect(opts.headers['X-Plex-Product']).toBe('Chromatix');
    expect(opts.headers['X-Plex-Client-Identifier']).toBeTruthy();
  });

  test('polling returns null while waiting and stores the token durably once authorised', async () => {
    mocked.get.mockResolvedValueOnce({ data: { authToken: null, expiresIn: 800 } });
    expect(await pollLinkPin(42)).toBeNull();

    mocked.get.mockResolvedValueOnce({ data: { authToken: 'linked-token', expiresIn: 700 } });
    expect(await pollLinkPin(42)).toBe('linked-token');
    expect(readAuthValue(config.storageTokenKey)).toBe('linked-token');
    expect(readAuthValue(config.storageServiceKey)).toBe('plex');
  });

  test('an expired PIN is reported as expired', async () => {
    mocked.get.mockResolvedValueOnce({ data: { authToken: null, expiresIn: 0 } });
    await expect(pollLinkPin(42)).rejects.toMatchObject({ pinExpired: true });
    mocked.get.mockRejectedValueOnce(httpError(404));
    await expect(pollLinkPin(42)).rejects.toMatchObject({ pinExpired: true });
  });
});

describe('Plex login with e-mail and password', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    resetAuthStorageMemory();
  });

  test('stores the token on success and never keeps the password', async () => {
    mocked.post.mockResolvedValue({ data: { authToken: 'pw-token' } });
    await signInWithPassword({ login: 'a@b.c', password: 'secret' });
    expect(mocked.post.mock.calls[0][0]).toBe('https://plex.tv/api/v2/users/signin');
    expect(mocked.post.mock.calls[0][1]).toEqual({ login: 'a@b.c', password: 'secret', rememberMe: true });
    expect(readAuthValue(config.storageTokenKey)).toBe('pw-token');
    expect(JSON.stringify(localStorage)).not.toContain('secret');
  });

  test('asks for the 2FA code when Plex requires it (1029) and sends it next time', async () => {
    mocked.post.mockRejectedValueOnce(
      httpError(401, { errors: [{ code: 1029, message: 'Please enter the verification code' }] })
    );
    await expect(signInWithPassword({ login: 'a@b.c', password: 'secret' })).rejects.toMatchObject({
      twoFactorRequired: true,
    });

    mocked.post.mockResolvedValueOnce({ data: { authToken: 'twofa-token' } });
    await signInWithPassword({ login: 'a@b.c', password: 'secret', verificationCode: '123456' });
    expect(mocked.post.mock.calls[1][1].verificationCode).toBe('123456');
  });

  test('reports wrong credentials', async () => {
    mocked.post.mockRejectedValueOnce(httpError(401, { errors: [{ code: 1001, message: 'Invalid' }] }));
    await expect(signInWithPassword({ login: 'a@b.c', password: 'bad' })).rejects.toMatchObject({
      invalidCredentials: true,
    });
  });
});

describe('Token check without logging out on network errors', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    resetAuthStorageMemory();
    saveToken();
  });

  function saveToken() {
    writeAuthValue(config.storageTokenKey, 'stored-token');
  }

  test('getUserInfo failure keeps the stored token and reports the status', async () => {
    mocked.get.mockRejectedValueOnce(httpError(undefined, undefined, 'ECONNABORTED'));
    await expect(getUserInfo()).rejects.toMatchObject({ code: 'plex.getUserInfo.1' });
    expect(readAuthValue(config.storageTokenKey)).toBe('stored-token');

    mocked.get.mockRejectedValueOnce(httpError(401));
    await expect(getUserInfo()).rejects.toMatchObject({ status: 401 });
    expect(readAuthValue(config.storageTokenKey)).toBe('stored-token');
  });

  test('verifyToken: 401/403 invalid, network/5xx unknown, success valid', async () => {
    mocked.get.mockResolvedValueOnce({ data: {} });
    expect(await verifyToken()).toBe('valid');
    mocked.get.mockRejectedValueOnce(httpError(401));
    expect(await verifyToken()).toBe('invalid');
    mocked.get.mockRejectedValueOnce(httpError(undefined, undefined, 'ERR_NETWORK'));
    expect(await verifyToken()).toBe('unknown');
    mocked.get.mockRejectedValueOnce(httpError(503));
    expect(await verifyToken()).toBe('unknown');
  });
});
