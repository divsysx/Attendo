import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = resolve(here, '..');
const source = resolve(webRoot, '..', 'timetables', 'latest.json');
const target = resolve(webRoot, 'public', 'timetables', 'latest.json');

if (!existsSync(source)) {
  console.error(`Missing timetable source: ${source}`);
  process.exit(1);
}

mkdirSync(dirname(target), { recursive: true });
copyFileSync(source, target);
console.log(`Synced timetable bundle: ${source} -> ${target}`);
