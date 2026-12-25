import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const distDir = resolve(here, '..', 'dist');
const indexHtml = resolve(distDir, 'index.html');
const notFoundHtml = resolve(distDir, '404.html');
const timetableJson = resolve(distDir, 'timetables', 'latest.json');

if (!existsSync(indexHtml)) {
  console.error('SPA verification failed: dist/index.html is missing.');
  process.exit(1);
}

if (existsSync(notFoundHtml)) {
  console.error(
    'SPA verification failed: dist/404.html must NOT exist (breaks Cloudflare Pages SPA fallback routing).',
  );
  process.exit(1);
}

if (!existsSync(timetableJson)) {
  console.error('SPA verification failed: dist/timetables/latest.json is missing.');
  process.exit(1);
}

console.log('SPA verification passed: dist/index.html and dist/timetables/latest.json exist, dist/404.html absent.');
