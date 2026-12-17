/**
 * Asset path handling for the built index.html.
 *
 * Web builds (default) use absolute root paths (`/static/...`, `/icon/...`) so that
 * deep SPA routes like `/artists/123` or `/debug/` load the same assets as `/`.
 * Relative paths (`./static/...`) resolve against the current route on such pages
 * (`/artists/static/...`) and produce a white page on reload.
 *
 * Electron builds load index.html via `file://`, where absolute paths point to the
 * filesystem root. Set VITE_ELECTRON=1 (or ELECTRON=1) to keep relative paths.
 */

export function isElectronBuild(env = process.env) {
  return env.VITE_ELECTRON === '1' || env.ELECTRON === '1';
}

export function getViteBase(env = process.env) {
  return isElectronBuild(env) ? './' : '/';
}

/**
 * Rewrite asset references in index.html to absolute (web) or relative (Electron).
 * @param {string} html
 * @param {{ relative?: boolean }} [options]
 * @returns {string}
 */
export function rewriteIndexHtmlPaths(html, { relative = false } = {}) {
  const prefix = relative ? './' : '/';

  // Flat assets/ leftovers → static/*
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
    // Absolute root paths → relative
    html = html.replace(/(href|src)="\/(static|icon|images|manifest\.json)/g, '$1="./$2');
    html = html.replace(/(href|src)="\/assets\//g, '$1="./static/');
  } else {
    // Relative paths → absolute root paths
    html = html.replace(/(href|src)=(["'])\.\/(static|icon|images|manifest\.json)/g, '$1=$2/$3');
    html = html.replace(/(href|src)=(["'])\/assets\//g, '$1=$2/static/');
  }
  return html;
}
