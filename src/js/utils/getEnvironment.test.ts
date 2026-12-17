// Tests generated using AI

import config from 'js/_config/config';

// getEnvironment caches its result, so import a fresh copy for each test
const loadEnvironment = async () => {
  vi.resetModules();
  const { default: getEnvironment } = await import('./getEnvironment');
  return getEnvironment();
};

describe('Testing "getEnvironment" function', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.stubEnv('VITE_ENV', 'local');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  test('Returns browser environment defaults', async () => {
    const envData = await loadEnvironment();
    expect(envData.appName).toBe('Chromatix');
    expect(envData.appPlatformId).toBe('web');
    expect(envData.appPlatformName).toBe('Web');
    expect(envData.deviceName).toBe('Chromatix for Web');
  });

  test('Formats VITE_DATE unix timestamp into readable date and time', async () => {
    // 2026-06-03 12:34:56 UTC
    vi.stubEnv('VITE_DATE', '1780490096');
    const envData = await loadEnvironment();
    expect(envData.webBuildDate).toMatch(/^\w+ \d+(?:st|nd|rd|th) \w+ 2026$/);
    expect(envData.webBuildTime).toMatch(/^\d{2}:\d{2}:\d{2}$/);
  });

  // DEVICE ID

  test('Generates a random device ID and stores it', async () => {
    const envData = await loadEnvironment();
    expect(envData.deviceId).toMatch(/^chromatix-[0-9a-f]{32}$/);
    expect(localStorage.getItem(config.storageDeviceIdKey)).not.toBeNull();
  });

  test('Reuses the stored device ID', async () => {
    const { deviceId } = await loadEnvironment();
    const envData = await loadEnvironment();
    expect(envData.deviceId).toBe(deviceId);
  });

  test('Generates a different device ID once storage is cleared', async () => {
    const { deviceId } = await loadEnvironment();
    localStorage.clear();
    const envData = await loadEnvironment();
    expect(envData.deviceId).not.toBe(deviceId);
  });

  test('Still returns a device ID when storing it fails', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError');
    });
    const envData = await loadEnvironment();
    expect(envData.deviceId).toMatch(/^chromatix-[0-9a-f]{32}$/);
    expect(localStorage.getItem(config.storageDeviceIdKey)).toBeNull();
  });
});
