import { describe, expect, it } from 'vitest';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

// Loaded via a computed file URL so the build helper stays outside the TS project
// (eslint's projectService would otherwise report a parsing conflict for lib/*.mjs).
const helperUrl = pathToFileURL(path.resolve(process.cwd(), 'lib/index-html-paths.mjs')).href;

const { getViteBase, isElectronBuild, rewriteIndexHtmlPaths } = await import(helperUrl);
const viteHtml = `<!doctype html><html><head>
  <link rel="icon" href="./icon/favicon.ico" sizes="any">
  <link rel="icon" href="/icon/icon.svg" type="image/svg+xml">
  <script type="module" crossorigin src="/static/js/index.abc123.js"></script>
  <link rel="stylesheet" crossorigin href="/static/css/index.def456.css">
  <link rel="manifest" href="./manifest.json">
</head><body></body></html>`;

const relativeHtml = `<!doctype html><html><head>
  <link rel="icon" href="./icon/favicon.ico" sizes="any">
  <script defer="defer" src="./static/js/index.abc123.js"></script>
  <link href="./static/css/index.def456.css" rel="stylesheet">
</head><body></body></html>`;

describe('index.html asset paths for deep routes', () => {
  it('uses absolute base for web builds and relative base only for Electron', () => {
    expect(getViteBase({})).toBe('/');
    expect(getViteBase({ VITE_ELECTRON: '1' })).toBe('./');
    expect(isElectronBuild({ ELECTRON: '1' })).toBe(true);
  });

  it('rewrites relative asset paths to absolute root paths for web builds', () => {
    const out = rewriteIndexHtmlPaths(relativeHtml);
    expect(out).toContain('src="/static/js/index.abc123.js"');
    expect(out).toContain('href="/static/css/index.def456.css"');
    expect(out).toContain('href="/icon/favicon.ico"');
    expect(out).not.toContain('./static/');
    expect(out).not.toContain('./icon/');
  });

  it('keeps absolute paths absolute and leaves external URLs untouched', () => {
    const out = rewriteIndexHtmlPaths(
      viteHtml + '<meta property="og:image" content="https://example.com/images/x.jpg">'
    );
    expect(out).toContain('src="/static/js/index.abc123.js"');
    expect(out).toContain('href="/static/css/index.def456.css"');
    expect(out).toContain('href="/icon/favicon.ico"');
    expect(out).toContain('href="/icon/icon.svg"');
    expect(out).toContain('href="/manifest.json"');
    expect(out).toContain('content="https://example.com/images/x.jpg"');
  });

  it('keeps relative paths for Electron (file://) builds', () => {
    const out = rewriteIndexHtmlPaths(viteHtml, { relative: true });
    expect(out).toContain('src="./static/js/index.abc123.js"');
    expect(out).toContain('href="./static/css/index.def456.css"');
    expect(out).toContain('href="./icon/icon.svg"');
    expect(out).toContain('href="./manifest.json"');
  });
});
