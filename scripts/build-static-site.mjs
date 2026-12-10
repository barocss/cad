// Unified static hosting builder for BaroCSS CAD (#1033):
// Assembles a single static deployment directory (`dist-site/`) suitable for Cloudflare Pages or Vercel:
//   /         -> apps/library-docs (VitePress showcase, docs, 77 /how/ demos, /llms*.txt)
//   /app/     -> apps/cad-studio   (5-Workspace CAD Studio + Quick-Fit ?embed=1)
//   /review/  -> apps/cad-viewer   (BaroCSS Review static bundle)
// Usage:
//   node scripts/build-static-site.mjs [--out dist-site] [--base /] [--skip-build]
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const repo = resolve(import.meta.dirname, '..');
const outIdx = process.argv.indexOf('--out');
const outDir = resolve(repo, outIdx >= 0 && process.argv[outIdx + 1] ? process.argv[outIdx + 1] : 'dist-site');
const baseIdx = process.argv.indexOf('--base');
const rawBase = baseIdx >= 0 && process.argv[baseIdx + 1]
  ? process.argv[baseIdx + 1]
  : (process.env.SITE_BASE || '/');
const siteBase = !rawBase || rawBase.trim() === '/'
  ? '/'
  : `/${rawBase.trim().replace(/^\/+|\/+$/g, '')}/`;
const skipBuild = process.argv.includes('--skip-build');

function run(cmd, args, env = {}) {
  const res = spawnSync(cmd, args, {
    cwd: repo,
    stdio: 'inherit',
    env: { ...process.env, ...env },
  });
  if (res.status !== 0) {
    throw new Error(`Command failed (${res.status}): ${cmd} ${args.join(' ')}`);
  }
}

if (!skipBuild) {
  run('pnpm', ['--filter', '@barocss/library-docs', 'generate:llms']);
  run('pnpm', ['--filter', '@barocss/library-docs', 'build'], {
    VITEPRESS_BASE: siteBase,
    VITE_STUDIO_URL: `${siteBase}app`,
    VITE_REVIEW_URL: `${siteBase}review`,
  });
  run('pnpm', ['--filter', '@barocss/cad-studio-app', 'exec', 'vite', 'build'], { VITE_BASE: `${siteBase}app/` });
  run('pnpm', ['--filter', '@barocss/cad-viewer-app', 'build']);
}

const docsDist = resolve(repo, 'apps/library-docs/docs/.vitepress/dist');
const studioDist = resolve(repo, 'apps/cad-studio/dist');
const viewerDist = resolve(repo, 'apps/cad-viewer/dist');

for (const [label, dir] of [['library-docs', docsDist], ['cad-studio', studioDist], ['cad-viewer', viewerDist]]) {
  if (!existsSync(dir)) throw new Error(`Missing ${label} build output at ${dir}`);
}

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

cpSync(docsDist, outDir, { recursive: true });
cpSync(studioDist, resolve(outDir, 'app'), { recursive: true });
cpSync(viewerDist, resolve(outDir, 'review'), { recursive: true });

// Regenerate base-prefixed llms*.txt directly in outDir so subpath deployments (e.g. /cad/) have working links
// without mutating repo-tracked docs/public/llms*.txt.
run('node', ['apps/library-docs/scripts/generate-llms.mjs', '--out-dir', outDir, '--base', siteBase]);

const headers = `# Static hosting security & caching headers (Cloudflare Pages / Netlify)
/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin

/app/*
  Content-Security-Policy: frame-ancestors 'self' https://barocss.dev https://*.barocss.dev https://barocss.com https://*.barocss.com https://*.pages.dev https://*.vercel.app http://127.0.0.1:* http://localhost:*
  Cross-Origin-Resource-Policy: cross-origin

/review/*
  Content-Security-Policy: frame-ancestors 'self' https://barocss.dev https://*.barocss.dev https://barocss.com https://*.barocss.com https://*.pages.dev https://*.vercel.app http://127.0.0.1:* http://localhost:*
  Cross-Origin-Resource-Policy: cross-origin

/assets/*
  Cache-Control: public, max-age=31536000, immutable

/app/assets/*
  Cache-Control: public, max-age=31536000, immutable

/llms*.txt
  Content-Type: text/plain; charset=utf-8
  Cache-Control: public, max-age=300
`;
writeFileSync(resolve(outDir, '_headers'), headers, 'utf8');

// GitHub Pages custom domain: root-hosted builds publish a CNAME so https://cad.barocss.com serves the site.
const customDomain = (process.env.SITE_CNAME ?? (siteBase === '/' ? 'cad.barocss.com' : '')).trim();
if (customDomain) writeFileSync(resolve(outDir, 'CNAME'), `${customDomain}\n`, 'utf8');

console.log(JSON.stringify({
  status: 'OK',
  outDir,
  routes: { docs: '/', studio: '/app/', review: '/review/', llms: '/llms.txt' },
}, null, 2));
