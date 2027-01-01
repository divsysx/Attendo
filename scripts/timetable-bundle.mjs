#!/usr/bin/env node
/**
 * Attendo OTA Timetable Bundle Compiler & Offline Signer (zero external dependencies).
 *
 * Usage:
 *   node scripts/timetable-bundle.mjs keygen [--key <path>] [--force]
 *   node scripts/timetable-bundle.mjs build --sequence <N> --revision <label> [options]
 *   Optional --saturday-effective-from <file.json> maps section names to YYYY-MM-DD.
 *   Carry the dates forward on subsequent revisions of the same term.
 *   node scripts/timetable-bundle.mjs verify [timetables/latest.json] [--pubkey <base64>]
 *
 * Private key storage (strictly outside git):
 *   Default: ~/.attendo/keys/timetable-signing.pem (mode 0600)
 *   Override: ATTENDO_TIMETABLE_KEY env var or --key <path>
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const FORMAT = 'attendo-timetable';
const SCHEMA_VERSION = 1;
const SIGNATURE_ALGORITHM = 'ecdsa-p256-sha256';
const DEFAULT_KEY_PATH = path.join(os.homedir(), '.attendo', 'keys', 'timetable-signing.pem');
const DEFAULT_ASSETS_DIR = path.join(REPO_ROOT, 'app', 'src', 'main', 'assets');
const DEFAULT_OUT_PATH = path.join(REPO_ROOT, 'timetables', 'latest.json');
const CORE_BUNDLE_KT = path.join(
  REPO_ROOT,
  'core',
  'src',
  'main',
  'kotlin',
  'com',
  'attendo',
  'core',
  'data',
  'TimetableBundle.kt',
);

// Release baseline. Later editions still require explicit term and migration flags.
const DEFAULT_SEQUENCE = 2;
const DEFAULT_TERM_HINT = {
  year: 2027,
  type: 'EVEN',
  startDate: '2027-01-01',
  endDate: '2027-04-30',
};
const DEFAULT_STEM_EXCEPTIONS = ['M-II', 'VM-I', 'EF-II', 'EVS-I', 'EM-II', 'AEW-II'];

// ---- Canonical JSON (UTF-16 code-unit key sort, matches Kotlin CanonicalJson) ----

function canonicalStringify(value) {
  if (value === null) return 'null';
  if (typeof value === 'boolean' || typeof value === 'number') return JSON.stringify(value);
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return '[' + value.map(canonicalStringify).join(',') + ']';
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const parts = [];
    for (const key of keys) {
      if (value[key] === undefined) continue;
      parts.push(`${JSON.stringify(key)}:${canonicalStringify(value[key])}`);
    }
    return '{' + parts.join(',') + '}';
  }
  throw new Error(`Unsupported JSON value type: ${typeof value}`);
}

// ---- CSV Parsing (matches TimetableCsv.kt & Glossary.kt) ----

function splitCsv(line) {
  const fields = [];
  let current = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted && ch === '"' && line[i + 1] === '"') {
      current += '"';
      i++;
    } else if (ch === '"') {
      quoted = !quoted;
    } else if (ch === ',' && !quoted) {
      fields.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (quoted) {
    throw new Error(`Unterminated quote in CSV line: ${line}`);
  }
  fields.push(current.trim());
  return fields;
}

const DAY_MAP = {
  mon: 'MON', monday: 'MON', m: 'MON',
  tue: 'TUE', tues: 'TUE', tuesday: 'TUE', t: 'TUE',
  wed: 'WED', weds: 'WED', wednesday: 'WED', w: 'WED',
  thu: 'THU', thur: 'THU', thurs: 'THU', thursday: 'THU', th: 'THU',
  fri: 'FRI', friday: 'FRI', f: 'FRI',
  sat: 'SAT', saturday: 'SAT', s: 'SAT',
  sun: 'SUN', sunday: 'SUN',
};

const DAY_ORDER = { MON: 1, TUE: 2, WED: 3, THU: 4, FRI: 5, SAT: 6, SUN: 7 };

const FIRST_START_HOUR = 8;
const LAST_END_HOUR = 18;

function fitsTimeGrid(startHour, units) {
  return Number.isInteger(startHour) && startHour >= FIRST_START_HOUR && startHour < LAST_END_HOUR &&
    Number.isInteger(units) && units >= 1 && startHour + units <= LAST_END_HOUR;
}

function parseHour(raw) {
  const text = raw.trim().toLowerCase().replace(/\s+/g, '');
  if (!text) return null;
  const pm = text.endsWith('pm');
  const am = text.endsWith('am');
  const digits = text.replace(/(am|pm)$/, '').split(':')[0];
  if (!/^\d+$/.test(digits)) return null;
  const hour = Number.parseInt(digits, 10);
  let hour24;
  if (pm && hour >= 1 && hour <= 11) hour24 = hour + 12;
  else if (am && hour === 12) hour24 = 0;
  else if (am || pm) hour24 = hour;
  else if (hour >= 1 && hour <= 5) hour24 = hour + 12;
  else hour24 = hour;
  return fitsTimeGrid(hour24, 1) ? hour24 : null;
}

function parseKind(raw) {
  const norm = (raw ?? '').trim().toLowerCase();
  if (norm === '' || norm === 'l' || norm === 'lec' || norm === 'lecture') return 'L';
  if (norm === 'p' || norm === 'prac' || norm === 'practical' || norm === 'lab') return 'P';
  if (norm === 't' || norm === 'tut' || norm === 'tutorial') return 'T';
  return null;
}

function parseTimetableCsv(rawText) {
  const text = rawText.replace(/^\uFEFF/, '');
  const bookings = [];
  const lines = text.split(/\r?\n/);
  for (let idx = 0; idx < lines.length; idx++) {
    const lineNo = idx + 1;
    const trimmed = lines[idx].trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const fields = splitCsv(trimmed);
    const first = (fields[0] ?? '').toLowerCase();
    if (first === 'day' || first === 'dayofweek') continue;
    if (fields.length < 6) {
      throw new Error(`timetable.csv line ${lineNo}: expected >= 6 fields, found ${fields.length}`);
    }
    const day = DAY_MAP[first];
    if (!day) throw new Error(`timetable.csv line ${lineNo}: unknown day '${fields[0]}'`);
    const startHour = parseHour(fields[1]);
    if (startHour === null) throw new Error(`timetable.csv line ${lineNo}: invalid startHour '${fields[1]}'`);
    const unitsStr = fields[2] === '' ? '1' : fields[2];
    if (!/^\d+$/.test(unitsStr)) throw new Error(`timetable.csv line ${lineNo}: invalid units '${fields[2]}'`);
    const units = Number.parseInt(unitsStr, 10);
    if (!fitsTimeGrid(startHour, units)) {
      throw new Error(`timetable.csv line ${lineNo}: ${startHour} + ${units}h exceeds TimeGrid (8..18)`);
    }
    const room = fields[3].trim() || null;
    const subject = fields[4].trim();
    const section = fields[5].trim();
    if (!subject) throw new Error(`timetable.csv line ${lineNo}: blank subject`);
    if (!section) throw new Error(`timetable.csv line ${lineNo}: blank section`);
    const faculty = (fields[6] ?? '').trim() || null;
    const kind = parseKind(fields[7]);
    if (!kind) throw new Error(`timetable.csv line ${lineNo}: unknown kind '${fields[7]}'`);
    const batch = (fields[8] ?? '').trim() || null;

    bookings.push({ day, startHour, units, room, subject, section, faculty, kind, batch });
  }
  return mergeAdjacent(bookings);
}

function cmpStr(a, b) {
  const sa = a ?? '';
  const sb = b ?? '';
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

function mergeAdjacent(bookings) {
  const ordered = [...bookings].sort(
    (a, b) =>
      DAY_ORDER[a.day] - DAY_ORDER[b.day] ||
      cmpStr(a.room, b.room) ||
      cmpStr(a.section, b.section) ||
      cmpStr(a.subject, b.subject) ||
      cmpStr(a.faculty, b.faculty) ||
      cmpStr(a.kind, b.kind) ||
      cmpStr(a.batch, b.batch) ||
      a.startHour - b.startHour,
  );
  const merged = [];
  for (const b of ordered) {
    const prev = merged[merged.length - 1];
    if (
      prev &&
      prev.day === b.day &&
      prev.room === b.room &&
      prev.subject === b.subject &&
      prev.section === b.section &&
      prev.faculty === b.faculty &&
      prev.kind === b.kind &&
      prev.batch === b.batch &&
      prev.startHour + prev.units === b.startHour
    ) {
      prev.units += b.units;
    } else {
      merged.push({ ...b });
    }
  }
  return merged.sort(
    (a, b) =>
      DAY_ORDER[a.day] - DAY_ORDER[b.day] ||
      a.startHour - b.startHour ||
      cmpStr(a.room, b.room) ||
      cmpStr(a.section, b.section),
  );
}

function parseGlossaryCsv(rawText) {
  const text = rawText.replace(/^\uFEFF/, '');
  const map = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const fields = splitCsv(line);
    if (fields.length < 2) continue;
    const code = fields[0].trim().toUpperCase();
    const name = fields[1].trim();
    if (!code || !name || code === 'CODE') continue;
    if (!(code in map)) map[code] = name;
  }
  return map;
}

const VALID_SEMESTER_TYPES = new Set(['ODD', 'EVEN', 'SUMMER']);
const VALID_KINDS = new Set(['L', 'P', 'T']);
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_INSTANT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

function isValidIsoDate(raw) {
  if (typeof raw !== 'string' || !ISO_DATE_RE.test(raw)) return false;
  const [y, m, d] = raw.split('-').map((n) => Number.parseInt(n, 10));
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function normalizeMigrations(rawMigrations) {
  if (!Array.isArray(rawMigrations)) {
    throw new Error('migrations must be an array');
  }
  return rawMigrations.map((cutover, index) => {
    if (!cutover || typeof cutover !== 'object') {
      throw new Error(`migrations[${index}] must be an object`);
    }
    const renames = {};
    for (const [from, to] of Object.entries(cutover.renames ?? {})) {
      const f = String(from).trim().toUpperCase();
      const t = String(to).trim().toUpperCase();
      if (!f || !t) throw new Error(`migrations[${index}].renames has blank key or value`);
      renames[f] = t;
    }
    if (!Array.isArray(cutover.introduced ?? [])) {
      throw new Error(`migrations[${index}].introduced must be an array`);
    }
    const introduced = (cutover.introduced ?? []).map((s) => String(s).trim().toUpperCase());
    if (introduced.some((s) => !s)) {
      throw new Error(`migrations[${index}].introduced has blank entry`);
    }
    return {
      sequence: cutover.sequence,
      effectiveFrom: cutover.effectiveFrom,
      renames,
      introduced,
    };
  });
}

function validatePayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Missing payload');
  }
  if (!Number.isInteger(payload.sequence) || payload.sequence < 1) {
    throw new Error(`Invalid sequence: ${payload.sequence}`);
  }
  if (typeof payload.revision !== 'string' || !payload.revision.trim()) {
    throw new Error('revision must not be blank');
  }
  if (
    typeof payload.publishedAt !== 'string' ||
    !ISO_INSTANT_RE.test(payload.publishedAt) ||
    Number.isNaN(Date.parse(payload.publishedAt))
  ) {
    throw new Error(`Invalid publishedAt: ${payload.publishedAt}`);
  }

  if (payload.termHint !== null && payload.termHint !== undefined) {
    const h = payload.termHint;
    if (typeof h !== 'object' || Array.isArray(h)) {
      throw new Error('Invalid termHint');
    }
    if (!Number.isInteger(h.year) || h.year < 2000 || h.year > 2100) {
      throw new Error(`Invalid termHint.year: ${h.year}`);
    }
    const termType = typeof h.type === 'string' ? h.type.trim().toUpperCase() : '';
    if (!VALID_SEMESTER_TYPES.has(termType)) {
      throw new Error(`Invalid termHint.type: ${h.type}`);
    }
    if (!isValidIsoDate(h.startDate)) {
      throw new Error(`Invalid termHint.startDate: ${h.startDate}`);
    }
    if (!isValidIsoDate(h.endDate)) {
      throw new Error(`Invalid termHint.endDate: ${h.endDate}`);
    }
    if (h.endDate < h.startDate) {
      throw new Error(`Invalid termHint: endDate (${h.endDate}) precedes startDate (${h.startDate})`);
    }
  }

  if (!Array.isArray(payload.stemExceptions) || payload.stemExceptions.some((s) => typeof s !== 'string' || !s.trim())) {
    throw new Error('stemExceptions must be an array of non-blank strings');
  }
  if (
    !Array.isArray(payload.recurringSaturdaySections) ||
    payload.recurringSaturdaySections.some((s) => typeof s !== 'string' || !s.trim())
  ) {
    throw new Error('recurringSaturdaySections must be an array of non-blank strings');
  }

  if (payload.saturdayEffectiveFrom !== undefined) {
    const dates = payload.saturdayEffectiveFrom;
    if (!dates || typeof dates !== 'object' || Array.isArray(dates) ||
        Object.entries(dates).some(([section, date]) =>
          !section || section.trim() !== section || typeof date !== 'string' || !isValidIsoDate(date))) {
      throw new Error('saturdayEffectiveFrom must map section names to ISO dates');
    }
  }
  if (!Array.isArray(payload.migrations)) {
    throw new Error('migrations must be an array');
  }
  let lastSeq = 0;
  for (const [index, cutover] of payload.migrations.entries()) {
    if (!cutover || typeof cutover !== 'object') {
      throw new Error(`migrations[${index}] must be an object`);
    }
    if (!Number.isInteger(cutover.sequence) || cutover.sequence < 1 || cutover.sequence > payload.sequence) {
      throw new Error(`migrations[${index}].sequence (${cutover.sequence}) out of range 1..${payload.sequence}`);
    }
    if (cutover.sequence <= lastSeq) {
      throw new Error('migrations must have strictly increasing sequences');
    }
    lastSeq = cutover.sequence;
    if (!isValidIsoDate(cutover.effectiveFrom)) {
      throw new Error(`migrations[${index}].effectiveFrom invalid: ${cutover.effectiveFrom}`);
    }
    if (!cutover.renames || typeof cutover.renames !== 'object' || Array.isArray(cutover.renames)) {
      throw new Error(`migrations[${index}].renames must be an object`);
    }
    for (const [from, to] of Object.entries(cutover.renames)) {
      if (typeof from !== 'string' || typeof to !== 'string' || !from.trim() || !to.trim()) {
        throw new Error(`migrations[${index}].renames has blank key or value`);
      }
    }
    if (!Array.isArray(cutover.introduced) || cutover.introduced.some((s) => typeof s !== 'string' || !s.trim())) {
      throw new Error(`migrations[${index}].introduced must be an array of non-blank strings`);
    }
  }

  for (const field of ['subjects', 'faculty']) {
    const dict = payload[field];
    if (!dict || typeof dict !== 'object' || Array.isArray(dict)) {
      throw new Error(`${field} must be an object`);
    }
    for (const [code, name] of Object.entries(dict)) {
      if (!code.trim() || typeof name !== 'string' || !name.trim()) {
        throw new Error(`${field} contains a blank code or name`);
      }
    }
  }

  if (!Array.isArray(payload.bookings) || payload.bookings.length === 0) {
    throw new Error('Bundle has no bookings');
  }
  for (const [i, b] of payload.bookings.entries()) {
    if (!b || typeof b !== 'object') throw new Error(`bookings[${i}] must be an object`);
    const day = typeof b.day === 'string' ? DAY_MAP[b.day.trim().toLowerCase()] : null;
    if (!day) throw new Error(`bookings[${i}].day invalid: ${b.day}`);
    if (!fitsTimeGrid(b.startHour, b.units)) {
      throw new Error(`bookings[${i}] violates TimeGrid: ${b.startHour} + ${b.units}h`);
    }
    if (typeof b.subject !== 'string' || !b.subject.trim() || typeof b.section !== 'string' || !b.section.trim()) {
      throw new Error(`bookings[${i}] missing subject or section`);
    }
    const kind = parseKind(b.kind ?? 'L');
    if (!kind || !VALID_KINDS.has(kind)) {
      throw new Error(`bookings[${i}].kind invalid: ${b.kind}`);
    }
  }
}

// ---- Key helpers ----

function resolveKeyPath(args) {
  return args.key || process.env.ATTENDO_TIMETABLE_KEY || DEFAULT_KEY_PATH;
}

function spkiBase64FromPublicKey(publicKey) {
  const der = publicKey.export({ type: 'spki', format: 'der' });
  return der.toString('base64');
}

function readPinnedPublicKey() {
  const src = fs.readFileSync(CORE_BUNDLE_KT, 'utf8');
  const match = src.match(/PINNED_PUBLIC_KEY_SPKI:\s*String\s*=\s*\n?\s*"([^"]+)"/);
  if (!match) throw new Error(`Could not locate PINNED_PUBLIC_KEY_SPKI in ${CORE_BUNDLE_KT}`);
  return match[1];
}

// ---- Commands ----

function cmdKeygen(args) {
  const keyPath = resolveKeyPath(args);
  if (fs.existsSync(keyPath) && !args.force) {
    const priv = crypto.createPrivateKey(fs.readFileSync(keyPath, 'utf8'));
    const pub = crypto.createPublicKey(priv);
    console.log(`Key already exists at ${keyPath} (pass --force to overwrite).`);
    console.log(`SPKI_BASE64=${spkiBase64FromPublicKey(pub)}`);
    return;
  }

  fs.mkdirSync(path.dirname(keyPath), { recursive: true, mode: 0o700 });
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  fs.writeFileSync(keyPath, pem, { mode: 0o600 });
  fs.chmodSync(keyPath, 0o600);

  console.log(`Generated ECDSA P-256 private key at ${keyPath} (mode 0600, outside git).`);
  console.log(`SPKI_BASE64=${spkiBase64FromPublicKey(publicKey)}`);
}

function cmdBuild(args) {
  const keyPath = resolveKeyPath(args);
  if (!fs.existsSync(keyPath)) {
    throw new Error(`Private key not found at ${keyPath}. Run 'keygen' first.`);
  }
  const sequence = Number.parseInt(args.sequence ?? String(DEFAULT_SEQUENCE), 10);
  if (!Number.isInteger(sequence) || sequence < 1) {
    throw new Error(`Invalid --sequence: ${args.sequence}`);
  }
  const revision = (args.revision ?? '2027-even-r1').trim();
  if (!revision) throw new Error('--revision must not be blank');

  if (sequence > 1 && !args['allow-default-term']) {
    const hasExplicitTerm =
      Boolean(args['no-term-hint']) ||
      Boolean(args['term-year'] && args['term-type'] && args['term-start'] && args['term-end']);
    if (!hasExplicitTerm || !args.migrations) {
      throw new Error(
        `sequence=${sequence} (> 1) requires explicit term flags (--term-year/--term-type/--term-start/--term-end or --no-term-hint) and --migrations <file> (or pass --allow-default-term)`,
      );
    }
  }

  const assetsDir = path.resolve(args.assets ?? DEFAULT_ASSETS_DIR);
  const outPath = path.resolve(args.out ?? DEFAULT_OUT_PATH);

  const bookings = parseTimetableCsv(fs.readFileSync(path.join(assetsDir, 'timetable.csv'), 'utf8'));
  const subjects = parseGlossaryCsv(fs.readFileSync(path.join(assetsDir, 'subjects.csv'), 'utf8'));
  const faculty = parseGlossaryCsv(fs.readFileSync(path.join(assetsDir, 'faculty.csv'), 'utf8'));

  if (bookings.length === 0) throw new Error('Parsed zero bookings from timetable.csv');

  const termHint =
    args['no-term-hint']
      ? null
      : {
          year: Number.parseInt(args['term-year'] ?? String(DEFAULT_TERM_HINT.year), 10),
          type: (args['term-type'] ?? DEFAULT_TERM_HINT.type).toUpperCase(),
          startDate: args['term-start'] ?? DEFAULT_TERM_HINT.startDate,
          endDate: args['term-end'] ?? DEFAULT_TERM_HINT.endDate,
        };

  const stemExceptions = (
    args['stem-exceptions']
      ? args['stem-exceptions'].split(',').map((s) => s.trim()).filter(Boolean)
      : DEFAULT_STEM_EXCEPTIONS
  ).map((s) => s.toUpperCase());

  const recurringSaturdaySections = args['recurring-saturdays'] !== undefined
    ? args['recurring-saturdays'].split(',').map((s) => s.trim()).filter(Boolean)
    : [...new Set(bookings.filter(b => b.day === 'SAT').map(b => b.section))].sort();

  const migrations = normalizeMigrations(
    args.migrations
      ? JSON.parse(fs.readFileSync(path.resolve(args.migrations), 'utf8'))
      : [],
  );

  const publishedAt = args['published-at'] ?? new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

  const payload = {
    sequence,
    revision,
    publishedAt,
    termHint,
    stemExceptions,
    recurringSaturdaySections,
    ...(args['saturday-effective-from'] !== undefined && {
      saturdayEffectiveFrom: JSON.parse(fs.readFileSync(args['saturday-effective-from'], 'utf8')),
    }),
    migrations,
    subjects,
    faculty,
    bookings,
  };

  validatePayload(payload);

  const canonical = canonicalStringify(payload);
  const privateKey = crypto.createPrivateKey(fs.readFileSync(keyPath, 'utf8'));
  const publicKey = crypto.createPublicKey(privateKey);
  const signatureDer = crypto.sign('sha256', Buffer.from(canonical, 'utf8'), privateKey);

  const ok = crypto.verify('sha256', Buffer.from(canonical, 'utf8'), publicKey, signatureDer);
  if (!ok) throw new Error('Self-verification of generated signature failed');

  const envelope = {
    format: FORMAT,
    schemaVersion: SCHEMA_VERSION,
    signature: {
      algorithm: SIGNATURE_ALGORITHM,
      value: signatureDer.toString('base64'),
    },
    payload,
  };

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(envelope, null, 2) + '\n', 'utf8');
  console.log(
    `Built & signed ${path.relative(REPO_ROOT, outPath)} (sequence=${sequence}, revision=${revision}, bookings=${bookings.length}, subjects=${Object.keys(subjects).length}, faculty=${Object.keys(faculty).length}).`,
  );
}

function cmdVerify(args, positional) {
  const bundlePath = path.resolve(positional[0] ?? DEFAULT_OUT_PATH);
  const pubKeyBase64 = args.pubkey || readPinnedPublicKey();
  const raw = fs.readFileSync(bundlePath, 'utf8');
  const doc = JSON.parse(raw);

  if (doc.format !== FORMAT) throw new Error(`Invalid format: ${doc.format}`);
  if (doc.schemaVersion !== SCHEMA_VERSION) throw new Error(`Invalid schemaVersion: ${doc.schemaVersion}`);
  if (!doc.signature || doc.signature.algorithm !== SIGNATURE_ALGORITHM || !doc.signature.value) {
    throw new Error(`Invalid signature algorithm: ${doc.signature?.algorithm}`);
  }
  validatePayload(doc.payload);

  const canonical = canonicalStringify(doc.payload);
  const publicKey = crypto.createPublicKey({
    key: Buffer.from(pubKeyBase64, 'base64'),
    format: 'der',
    type: 'spki',
  });
  const sigBytes = Buffer.from(doc.signature.value, 'base64');
  const verified = crypto.verify('sha256', Buffer.from(canonical, 'utf8'), publicKey, sigBytes);
  if (!verified) {
    throw new Error('Signature verification FAILED');
  }

  console.log(
    `OK: ${path.relative(REPO_ROOT, bundlePath)} verified (sequence=${doc.payload.sequence}, revision=${doc.payload.revision}, bookings=${doc.payload.bookings.length}).`,
  );
}

// ---- CLI Parser ----

function parseArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const name = token.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        flags[name] = true;
      } else {
        flags[name] = next;
        i++;
      }
    } else {
      positional.push(token);
    }
  }
  return { flags, positional };
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const [command, ...rest] = process.argv.slice(2);
  const { flags, positional } = parseArgs(rest);

  try {
    switch (command) {
      case 'keygen':
        cmdKeygen(flags);
        break;
      case 'build':
        cmdBuild(flags);
        break;
      case 'verify':
        cmdVerify(flags, positional);
        break;
      default:
        console.error('Usage: node scripts/timetable-bundle.mjs <keygen|build|verify> [options]');
        process.exit(1);
    }
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
}
