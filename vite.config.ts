import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import svgr from 'vite-plugin-svgr';
import { visualizer } from 'rollup-plugin-visualizer';

const isElectronBuild = process.env.VITE_ELECTRON === '1' || process.env.ELECTRON === '1';

const normalizeBasePath = (rawBase?: string): string => {
  if (!rawBase) return '/';
  const trimmed = rawBase.trim();
  if (!trimmed || trimmed === '/') return '/';
  if (trimmed === './') return './';
  const stripped = trimmed.replace(/^\/+|\/+$/g, '');
  return stripped ? `/${stripped}/` : '/';
};

const basePath = isElectronBuild ? './' : normalizeBasePath(process.env.VITE_BASE_PATH);

/**
 * Rewrites root-relative public asset paths in index.html (e.g. `/icon/...`) and
 * `manifest.json` so subpath builds (`VITE_BASE_PATH=/slim/`) serve every asset
 * under that subpath while standard builds stay on `/`.
 */
const subpathAssetsPlugin = {
  name: 'subpath-assets',
  transformIndexHtml(html: string) {
    if (basePath === '/' || basePath === './') return html;
    return html.replace(/(href|src)=(["'])\/(icon|images|manifest\.json)/g, `$1=$2${basePath}$3`);
  },
  writeBundle(options: { dir?: string }) {
    if (basePath === '/' || basePath === './') return;
    const outDir = options.dir
      ? isAbsolute(options.dir)
        ? options.dir
        : join(process.cwd(), options.dir)
      : join(process.cwd(), 'build');
    const manifestPath = join(outDir, 'manifest.json');
    if (!existsSync(manifestPath)) return;
    try {
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      const withPrefix = (p: unknown) => {
        if (typeof p !== 'string' || !p.startsWith('/') || p.startsWith(basePath)) return p;
        return `${basePath}${p.slice(1)}`;
      };
      if (manifest.start_url) manifest.start_url = withPrefix(manifest.start_url);
      if (manifest.scope) manifest.scope = withPrefix(manifest.scope);
      if (Array.isArray(manifest.icons)) {
        manifest.icons = manifest.icons.map((icon: { src?: string }) => ({
          ...icon,
          src: withPrefix(icon.src),
        }));
      }
      writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
    } catch {
      // ignore malformed manifest
    }
  },
};

/**
 * Forces a full page reload when a hook file is saved, instead of hot-swapping it.
 */
const fullReloadOnHooksChange = {
  name: 'full-reload-on-hooks-change',
  handleHotUpdate({ file, server }: { file: string; server: any }) {
    if (file.includes('/src/js/hooks/')) {
      server.ws.send({ type: 'full-reload' });
      return [];
    }
  },
};

export default defineConfig({
  base: basePath,
  appType: 'spa',
  plugins: [
    react(),
    svgr(),
    subpathAssetsPlugin,
    fullReloadOnHooksChange,
    !!process.env.ANALYZE && visualizer({ open: true, filename: 'build/stats.html', gzipSize: true, brotliSize: true }),
  ],
  resolve: {
    tsconfigPaths: true,
  },
  server: {
    host: true,
    port: 4000,
    open: true,
  },
  build: {
    outDir: 'build',
    assetsDir: 'static',
    sourcemap: false,
    target: 'es2020',
    rolldownOptions: {
      output: {
        // CRA-compatible folder layout for static hosting:
        //   static/js/*.js  static/css/*.css  static/media/*
        entryFileNames: 'static/js/[name].[hash].js',
        chunkFileNames: 'static/js/[name].[hash].js',
        assetFileNames: (assetInfo) => {
          const fileName = assetInfo.names?.[0] || assetInfo.name || '';
          if (fileName.endsWith('.css')) {
            return 'static/css/[name].[hash][extname]';
          }
          return 'static/media/[name].[hash][extname]';
        },
        codeSplitting: {
          includeDependenciesRecursively: false,
          groups: [
            {
              name: 'dashjs',
              test: /node_modules\/dashjs\//,
              priority: 30,
            },
            // Group tiny related lazy pages into cohesive chunks to eliminate dozens of
            // micro-chunk RTTs and two-hop waterfalls (e.g. *GenreArray -> GenericTagArray)
            // without pulling shared entry modules into lazy chunks.
            {
              name: 'tag-pages',
              test: /\/src\/js\/pages\/(GenericTag(Array|Items)|(Artist|Album)(Genre|Mood|Style|Tag)(Array|Items))\.jsx$/,
              priority: 20,
            },
            {
              name: 'collection-pages',
              test: /\/src\/js\/pages\/(Artist|Album)Collection(Array|Items)\.jsx$/,
              priority: 20,
            },
            {
              name: 'settings-pages',
              test: /\/src\/js\/(pages|components)\/Settings/,
              priority: 20,
            },
            {
              name: 'modals',
              test: /\/src\/js\/(modals\/|components\/ModalWrap\/)/,
              priority: 20,
            },
          ],
        },
      },
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./vitest.setup.ts'],
    include: ['src/**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/_archived/**'],
    env: {
      VITE_ENV: 'local',
    },
  },
});
