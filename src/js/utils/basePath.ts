/**
 * Subpath routing helpers driven by Vite's `import.meta.env.BASE_URL` (set via `VITE_BASE_PATH`).
 * Defaults to `/` with backwards-compatible `/debug` fallback when hosted at web root.
 */

/** Normalises a base path to start and end with `/` (e.g. `slim` -> `/slim/`, `/` -> `/`). */
export const normalizeBasePath = (rawBase?: string | null): string => {
  if (!rawBase) return '/';
  const trimmed = rawBase.trim();
  if (!trimmed || trimmed === '/' || trimmed === './') return '/';
  const stripped = trimmed.replace(/^\/+|\/+$/g, '');
  return stripped ? `/${stripped}/` : '/';
};

/** Returns the active router basename without trailing slash, or `undefined` when at root `/`. */
export const getRouterBasename = (
  pathname: string = typeof window !== 'undefined' ? window.location.pathname : '/',
  baseUrl: string | undefined = import.meta.env.BASE_URL
): string | undefined => {
  const base = normalizeBasePath(baseUrl);
  if (base !== '/') {
    const trimmed = base.slice(0, -1);
    if (pathname === trimmed || pathname.startsWith(trimmed + '/')) {
      return trimmed;
    }
    return undefined;
  }
  if (pathname === '/debug' || pathname.startsWith('/debug/')) {
    return '/debug';
  }
  if (pathname === '/slim' || pathname.startsWith('/slim/')) {
    return '/slim';
  }
  return undefined;
};

/** Strips the active base path (or `/debug`) prefix from a URL pathname, always returning a leading `/`. */
export const stripBasePath = (pathname: string, baseUrl: string | undefined = import.meta.env.BASE_URL): string => {
  const basename = getRouterBasename(pathname, baseUrl);
  if (!basename) return pathname || '/';
  if (pathname === basename) return '/';
  if (pathname.startsWith(basename + '/')) {
    return pathname.slice(basename.length) || '/';
  }
  return pathname || '/';
};

/** Returns the app's base origin+path URL (used for OAuth/redirect callbacks). */
export const getAppBaseUrl = (
  origin: string = typeof window !== 'undefined' ? window.location.origin : '',
  pathname: string = typeof window !== 'undefined' ? window.location.pathname : '/',
  baseUrl: string | undefined = import.meta.env.BASE_URL
): string => {
  const basename = getRouterBasename(pathname, baseUrl);
  return basename ? `${origin}${basename}/` : origin;
};
