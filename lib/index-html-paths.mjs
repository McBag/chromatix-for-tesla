/**
 * Asset path handling for the built index.html and manifest.json.
 *
 * Web builds use absolute paths under the configured base (`/` by default, or e.g.
 * `/slim/` when `VITE_BASE_PATH=/slim/` is set) so deep SPA routes like `/artists/123`
 * or `/slim/artists/123/456` load the same assets on reload.
 *
 * Electron builds load index.html via `file://`, where absolute paths point to the
 * filesystem root. Set VITE_ELECTRON=1 (or ELECTRON=1) to keep relative paths.
 */

export function isElectronBuild(env = process.env) {
  return env.VITE_ELECTRON === '1' || env.ELECTRON === '1';
}

/**
 * Normalise a base path to start and end with `/` (e.g. `slim` -> `/slim/`, `/` -> `/`).
 * @param {string | undefined | null} rawBase
 * @returns {string}
 */
export function normalizeBasePath(rawBase) {
  if (!rawBase || typeof rawBase !== 'string') return '/';
  const trimmed = rawBase.trim();
  if (!trimmed || trimmed === '/') return '/';
  if (trimmed === './') return './';
  const stripped = trimmed.replace(/^\/+|\/+$/g, '');
  return stripped ? `/${stripped}/` : '/';
}

export function getViteBase(env = process.env) {
  if (isElectronBuild(env)) return './';
  return normalizeBasePath(env.VITE_BASE_PATH);
}

/**
 * Rewrite asset references in index.html to the target base path (default `/`) or relative `./`.
 * Leaves external URLs (`http://`, `https://`, `//`) untouched and avoids double-prefixing.
 * @param {string} html
 * @param {{ relative?: boolean; basePath?: string }} [options]
 * @returns {string}
 */
export function rewriteIndexHtmlPaths(html, { relative = false, basePath = '/' } = {}) {
  const prefix = relative ? './' : normalizeBasePath(basePath);

  // Flat assets/ leftovers -> static/*
  html = html.replace(
    /(["'])(?:\.\/|\/)?assets\/([^"']+\.css)\1/g,
    (_m, q, name) => `${q}${prefix}static/css/${name}${q}`
  );
  html = html.replace(
    /(["'])(?:\.\/|\/)?assets\/([^"']+\.js)\1/g,
    (_m, q, name) => `${q}${prefix}static/js/${name}${q}`
  );
  html = html.replace(/(["'])(?:\.\/|\/)?assets\//g, `$1${prefix}static/media/`);

  if (relative) {
    html = html.replace(/(href|src)=(["'])\/(static|icon|images|manifest\.json)/g, '$1=$2./$3');
    html = html.replace(/(href|src)=(["'])\/assets\//g, '$1=$2./static/');
    return html;
  }

  // Relative paths -> target base path
  html = html.replace(/(href|src)=(["'])\.\/(static|icon|images|manifest\.json)/g, `$1=$2${prefix}$3`);
  html = html.replace(/(href|src)=(["'])\/assets\//g, `$1=$2${prefix}static/`);

  // Root-relative paths -> target base path when deploying under a subpath (e.g. /slim/)
  if (prefix !== '/') {
    html = html.replace(/(href|src)=(["'])\/(static|icon|images|manifest\.json)/g, `$1=$2${prefix}$3`);
  }

  return html;
}

/**
 * Rewrite root-relative paths inside public/manifest.json for a subpath deploy.
 * @param {string} manifestText
 * @param {{ basePath?: string }} [options]
 * @returns {string}
 */
export function rewriteManifestPaths(manifestText, { basePath = '/' } = {}) {
  const prefix = normalizeBasePath(basePath);
  if (prefix === '/' || prefix === './') return manifestText;
  const manifest = JSON.parse(manifestText);
  const withPrefix = (p) => {
    if (typeof p !== 'string' || !p.startsWith('/')) return p;
    if (p.startsWith(prefix)) return p;
    return `${prefix}${p.slice(1)}`;
  };
  if (manifest.start_url) manifest.start_url = withPrefix(manifest.start_url);
  if (manifest.scope) manifest.scope = withPrefix(manifest.scope);
  if (Array.isArray(manifest.icons)) {
    manifest.icons = manifest.icons.map((icon) => ({
      ...icon,
      src: withPrefix(icon.src),
    }));
  }
  return JSON.stringify(manifest, null, 2) + '\n';
}
