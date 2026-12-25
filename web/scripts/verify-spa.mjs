import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const distDir = resolve(here, '..', 'dist');

const requiredFiles = [
  'index.html',
  'manifest.webmanifest',
  'apple-touch-icon.png',
  'icon-192.png',
  'icon-512.png',
  'icon-512-maskable.png',
  'timetables/latest.json',
  'sw.js',
];

for (const rel of requiredFiles) {
  const full = resolve(distDir, rel);
  if (!existsSync(full)) {
    console.error(`SPA/PWA verification failed: dist/${rel} is missing.`);
    process.exit(1);
  }
}

const notFoundHtml = resolve(distDir, '404.html');
if (existsSync(notFoundHtml)) {
  console.error(
    'SPA verification failed: dist/404.html must NOT exist (breaks Cloudflare Pages SPA fallback routing).',
  );
  process.exit(1);
}

console.log(
  'SPA/PWA verification passed: dist/index.html, manifest.webmanifest, apple-touch-icon.png, icons, timetables/latest.json, and sw.js exist; dist/404.html absent.',
);
