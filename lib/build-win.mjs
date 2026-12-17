import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

process.env.VITE_VERSION = pkg.version;
process.env.VITE_DATE = String(Math.floor(Date.now() / 1000));
// Already-set env wins over .env, so a dev file cannot compile the console API
// or local Jellyfin credentials into the Tesla bundle.
process.env.VITE_ENV = 'production';

// Forward optional extra args (e.g. `--outDir build-slim`) and keep VITE_BASE_PATH intact.
const extraArgs = process.argv.slice(2);
const outDirIdx = extraArgs.findIndex((a) => a === '--outDir');
const outDirArg = outDirIdx !== -1 && extraArgs[outDirIdx + 1] ? extraArgs[outDirIdx + 1] : process.env.VITE_OUT_DIR;

const viteArgs = ['vite', 'build', ...extraArgs];
const vite = spawnSync('npx', viteArgs, {
  stdio: 'inherit',
  shell: true,
  cwd: root,
  env: { ...process.env },
});

if ((vite.status ?? 1) !== 0) {
  process.exit(vite.status ?? 1);
}

// Reshape to CRA-compatible static/ tree + asset-manifest.json for Tesla static hosting
// Do not use shell:true here — spaces in the project path would break the args.
const finalizeArgs = [join(__dirname, 'finalize-cra-layout.mjs')];
if (outDirArg) {
  finalizeArgs.push('--outDir', outDirArg);
}

const finalize = spawnSync(process.execPath, finalizeArgs, {
  stdio: 'inherit',
  shell: false,
  cwd: root,
  env: { ...process.env },
});

process.exit(finalize.status ?? 1);
