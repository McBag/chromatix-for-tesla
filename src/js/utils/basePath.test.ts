// Tests generated using AI

import { DEBUG_LOG_PATH } from 'js/debug/debugLog';

import { getAppBaseUrl, getRouterBasename, normalizeBasePath, stripBasePath } from './basePath';

describe('Testing subpath basePath helpers', () => {
  test('normalizeBasePath normalises root and arbitrary subpaths', () => {
    expect(normalizeBasePath(undefined)).toBe('/');
    expect(normalizeBasePath('')).toBe('/');
    expect(normalizeBasePath('/')).toBe('/');
    expect(normalizeBasePath('./')).toBe('/');
    expect(normalizeBasePath('slim')).toBe('/slim/');
    expect(normalizeBasePath('/slim')).toBe('/slim/');
    expect(normalizeBasePath('/slim/')).toBe('/slim/');
    expect(normalizeBasePath('/music/slim/')).toBe('/music/slim/');
  });

  test('getRouterBasename handles default root, legacy /debug, /slim fallback, and configured subpath', () => {
    expect(getRouterBasename('/libraries/1/artists', '/')).toBeUndefined();
    expect(getRouterBasename('/debug/libraries/1/artists', '/')).toBe('/debug');
    expect(getRouterBasename('/debug', '/')).toBe('/debug');
    expect(getRouterBasename('/debug-other', '/')).toBeUndefined();
    expect(getRouterBasename('/slim/libraries/1/artists', '/')).toBe('/slim');
    expect(getRouterBasename('/slim/artists/123/456', '/slim/')).toBe('/slim');
    expect(getRouterBasename('/slim', '/slim/')).toBe('/slim');
    // Subpath build served at root falls back cleanly instead of prefixing links with a missing subpath
    expect(getRouterBasename('/libraries/3/artists', '/slim/')).toBeUndefined();
  });

  test('stripBasePath removes configured subpath or /debug cleanly for deep routes', () => {
    expect(stripBasePath('/slim/artists/123/456', '/slim/')).toBe('/artists/123/456');
    expect(stripBasePath('/slim/libraries/1/artists', '/slim/')).toBe('/libraries/1/artists');
    expect(stripBasePath('/slim', '/slim/')).toBe('/');
    expect(stripBasePath('/slim/', '/slim/')).toBe('/');
    expect(stripBasePath('/debug/libraries/1/albums', '/')).toBe('/libraries/1/albums');
    expect(stripBasePath('/libraries/1/albums', '/')).toBe('/libraries/1/albums');
  });

  test('getAppBaseUrl preserves subpath for redirects', () => {
    expect(getAppBaseUrl('https://example.local', '/', '/')).toBe('https://example.local');
    expect(getAppBaseUrl('https://example.local', '/debug/artists', '/')).toBe('https://example.local/debug/');
    expect(getAppBaseUrl('https://example.local', '/slim/artists/1/2', '/slim/')).toBe('https://example.local/slim/');
  });

  test('server-side debug log endpoint stays root-absolute regardless of subpath', () => {
    expect(DEBUG_LOG_PATH).toBe('/__chromatix-debug-log');
    expect(DEBUG_LOG_PATH.startsWith('/')).toBe(true);
  });
});
