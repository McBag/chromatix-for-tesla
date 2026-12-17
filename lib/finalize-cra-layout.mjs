/**
 * Post-process the Vite build so the output matches the CRA layout expected
 * by static hosting deployments:
 *
 *   <outDir>/
 *     index.html
 *     asset-manifest.json
 *     manifest.json
 *     robots.txt
 *     sitemap.xml
 *     icon/
 *     static/
 *       css/
 *       js/
 *       media/
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, extname, isAbsolute, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getViteBase, isElectronBuild, rewriteIndexHtmlPaths, rewriteManifestPaths } from './index-html-paths.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, '..');

const args = process.argv.slice(2);
const outDirIdx = args.findIndex((a) => a === '--outDir');
const outDirName = (outDirIdx !== -1 && args[outDirIdx + 1]) || process.env.VITE_OUT_DIR || 'build';
const buildPath = isAbsolute(outDirName) ? outDirName : join(root, outDirName);
const basePath = getViteBase();

function walk(dir, files = []) {
  if (!existsSync(dir)) return files;
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, files);
    else files.push(full);
  }
  return files;
}

function toPosix(p) {
  return p.replace(/\\/g, '/');
}

// If Vite still emitted a flat assets/ folder, move files into CRA layout.
const legacyAssets = join(buildPath, 'assets');
if (existsSync(legacyAssets)) {
  const cssDir = join(buildPath, 'static', 'css');
  const jsDir = join(buildPath, 'static', 'js');
  const mediaDir = join(buildPath, 'static', 'media');
  mkdirSync(cssDir, { recursive: true });
  mkdirSync(jsDir, { recursive: true });
  mkdirSync(mediaDir, { recursive: true });

  for (const file of readdirSync(legacyAssets)) {
    const src = join(legacyAssets, file);
    if (!statSync(src).isFile()) continue;
    const ext = extname(file).toLowerCase();
    let destDir = mediaDir;
    if (ext === '.css') destDir = cssDir;
    else if (ext === '.js' || ext === '.mjs' || ext === '.map') destDir = jsDir;
    renameSync(src, join(destDir, file));
  }

  try {
    if (readdirSync(legacyAssets).length === 0) rmdirSync(legacyAssets);
  } catch {
    // ignore
  }
}

// Normalize index.html asset paths for the configured basePath (default `/`, or e.g. `/slim/`)
const indexPath = join(buildPath, 'index.html');
if (existsSync(indexPath)) {
  const html = readFileSync(indexPath, 'utf8');
  writeFileSync(indexPath, rewriteIndexHtmlPaths(html, { relative: isElectronBuild(), basePath }));
}

// Normalize manifest.json paths when building for a subpath
const manifestPath = join(buildPath, 'manifest.json');
if (existsSync(manifestPath) && !isElectronBuild() && basePath !== '/') {
  const manifestText = readFileSync(manifestPath, 'utf8');
  writeFileSync(manifestPath, rewriteManifestPaths(manifestText, { basePath }));
}

console.log(
  `[finalize-cra-layout] ${outDirName}/index.html asset paths: ${isElectronBuild() ? 'relative (Electron)' : `absolute (base=${basePath})`}`
);

// Generate CRA-style asset-manifest.json
const files = {};
const entrypoints = [];

for (const full of walk(buildPath)) {
  const rel = './' + toPosix(relative(buildPath, full));
  if (rel.startsWith('./static/css/') && rel.endsWith('.css')) {
    const base = rel.split('/').pop();
    if (base.startsWith('index.') || base.startsWith('main.')) {
      files['main.css'] = rel;
      entrypoints.push(rel.replace(/^\.\//, ''));
    }
    files[rel.replace(/^\.\//, '')] = rel;
  } else if (rel.startsWith('./static/js/') && rel.endsWith('.js') && !rel.includes('.LICENSE')) {
    const base = rel.split('/').pop();
    if (base.startsWith('index.') || base.startsWith('main.')) {
      files['main.js'] = rel;
      entrypoints.push(rel.replace(/^\.\//, ''));
    }
    files[rel.replace(/^\.\//, '')] = rel;
  } else if (rel.startsWith('./static/media/')) {
    files[rel.replace(/^\.\//, '')] = rel;
  } else if (rel === './index.html') {
    files['index.html'] = rel;
  }
}

writeFileSync(join(buildPath, 'asset-manifest.json'), JSON.stringify({ files, entrypoints }, null, 2) + '\n');

console.log('[finalize-cra-layout] asset-manifest.json written');
