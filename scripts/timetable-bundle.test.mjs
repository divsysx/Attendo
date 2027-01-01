import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SCRIPT = path.join(__dirname, 'timetable-bundle.mjs');

function canonicalStringify(value) {
  if (value === null) return 'null';
  if (typeof value === 'boolean' || typeof value === 'number') return JSON.stringify(value);
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalStringify).join(',') + ']';
  const keys = Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return (
    '{' +
    keys
      .filter((k) => value[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonicalStringify(value[k])}`)
      .join(',') +
    '}'
  );
}

function makeTempFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'attendo-bundle-test-'));
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const keyPath = path.join(dir, 'signing.pem');
  fs.writeFileSync(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  const spki = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  return { dir, privateKey, keyPath, spki };
}

function signBundle(payload, privateKey) {
  const canonical = canonicalStringify(payload);
  const sig = crypto.sign('sha256', Buffer.from(canonical, 'utf8'), privateKey);
  return {
    format: 'attendo-timetable',
    schemaVersion: 1,
    signature: {
      algorithm: 'ecdsa-p256-sha256',
      value: sig.toString('base64'),
    },
    payload,
  };
}

test('M7 verify rejects bundle whose termHint.endDate precedes startDate', () => {
  const { dir, privateKey, spki } = makeTempFixture();
  try {
    const bundlePath = path.join(dir, 'inverted-dates.json');
    const envelope = signBundle(
      {
        sequence: 1,
        revision: '2026-odd-r1',
        publishedAt: '2026-09-17T00:00:00Z',
        termHint: {
          year: 2026,
          type: 'ODD',
          startDate: '2026-11-20',
          endDate: '2026-07-28',
        },
        stemExceptions: ['ECA-A'],
        recurringSaturdaySections: [],
        migrations: [],
        subjects: { ADEC: 'ADEC' },
        faculty: {},
        bookings: [
          {
            day: 'MON',
            startHour: 9,
            units: 2,
            room: '204',
            subject: 'ADEC',
            section: '2nd Yr CSE-A',
            faculty: null,
            kind: 'L',
            batch: null,
          },
        ],
      },
      privateKey,
    );
    fs.writeFileSync(bundlePath, JSON.stringify(envelope, null, 2));

    assert.throws(
      () => execFileSync(process.execPath, [SCRIPT, 'verify', bundlePath, '--pubkey', spki], { stdio: 'pipe' }),
      /endDate|termHint/i,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('M7 verify rejects bundle with migration sequence exceeding payload sequence or non-increasing sequences', () => {
  const { dir, privateKey, spki } = makeTempFixture();
  try {
    const bundlePath = path.join(dir, 'bad-migrations.json');
    const envelope = signBundle(
      {
        sequence: 2,
        revision: '2026-odd-r2',
        publishedAt: '2026-09-17T00:00:00Z',
        termHint: {
          year: 2026,
          type: 'ODD',
          startDate: '2026-07-28',
          endDate: '2026-11-20',
        },
        stemExceptions: [],
        recurringSaturdaySections: [],
        migrations: [
          { sequence: 2, effectiveFrom: '2026-09-17', renames: {}, introduced: [] },
          { sequence: 2, effectiveFrom: '2026-10-15', renames: {}, introduced: [] },
        ],
        subjects: { ADEC: 'ADEC' },
        faculty: {},
        bookings: [
          {
            day: 'MON',
            startHour: 9,
            units: 2,
            room: '204',
            subject: 'ADEC',
            section: '2nd Yr CSE-A',
            faculty: null,
            kind: 'L',
            batch: null,
          },
        ],
      },
      privateKey,
    );
    fs.writeFileSync(bundlePath, JSON.stringify(envelope, null, 2));

    assert.throws(
      () => execFileSync(process.execPath, [SCRIPT, 'verify', bundlePath, '--pubkey', spki], { stdio: 'pipe' }),
      /migration|sequence/i,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('M7 build with sequence > 1 refuses silent defaults unless explicit term and migrations flags are supplied', () => {
  const { dir, keyPath } = makeTempFixture();
  try {
    const outPath = path.join(dir, 'seq2.json');
    assert.throws(
      () =>
        execFileSync(
          process.execPath,
          [SCRIPT, 'build', '--sequence', '2', '--revision', '2027-even-r1', '--key', keyPath, '--out', outPath],
          { stdio: 'pipe' },
        ),
      /term|migrations|sequence/i,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('M7 build strips UTF-8 BOM from CSV headers, parses quoted commas in glossary CSVs, and uppercases migration codes', () => {
  const { dir, keyPath, spki } = makeTempFixture();
  try {
    const assetsDir = path.join(dir, 'assets');
    fs.mkdirSync(assetsDir, { recursive: true });
    fs.writeFileSync(
      path.join(assetsDir, 'timetable.csv'),
      '\uFEFFday,startHour,units,room,subject,section,faculty,kind,batch\nMON,9,2,"Room 5, Annexe",ADEC,2nd Yr CSE-A,RHS,L,\n',
    );
    fs.writeFileSync(
      path.join(assetsDir, 'subjects.csv'),
      '\uFEFFcode,name\nadec,"Analog, Digital, and ""Mixed"" Circuits"\n',
    );
    fs.writeFileSync(
      path.join(assetsDir, 'faculty.csv'),
      '\uFEFFcode,name\nrhs,"Sharma, Dr. R.H."\n',
    );
    const migrationsPath = path.join(dir, 'migrations.json');
    const saturdayPath = path.join(dir, 'saturdays.json');
    const dates = { '2nd Yr CSE-A': '2026-10-05' };
    fs.writeFileSync(saturdayPath, JSON.stringify(dates));
    fs.writeFileSync(
      migrationsPath,
      JSON.stringify([
        {
          sequence: 2,
          effectiveFrom: '2026-09-17',
          renames: { ' sfl ': ' fit india ' },
          introduced: [' mldl '],
        },
      ]),
    );
    const outPath = path.join(dir, 'out.json');

    execFileSync(
      process.execPath,
      [
        SCRIPT,
        'build',
        '--sequence',
        '2',
        '--revision',
        '2026-odd-r2',
        '--assets',
        assetsDir,
        '--term-year',
        '2026',
        '--term-type',
        'ODD',
        '--term-start',
        '2026-07-28',
        '--term-end',
        '2026-11-20',
        '--migrations',
        migrationsPath,
        '--saturday-effective-from',
        saturdayPath,
        '--key',
        keyPath,
        '--out',
        outPath,
      ],
      { stdio: 'pipe' },
    );

    execFileSync(process.execPath, [SCRIPT, 'verify', outPath, '--pubkey', spki], { stdio: 'pipe' });

    const built = JSON.parse(fs.readFileSync(outPath, 'utf8'));
    assert.deepEqual(built.payload.saturdayEffectiveFrom, dates);
    assert.equal(Object.keys(built.payload.subjects).length, 1);
    assert.equal(built.payload.subjects.ADEC, 'Analog, Digital, and "Mixed" Circuits');
    assert.equal(built.payload.faculty.RHS, 'Sharma, Dr. R.H.');
    assert.deepEqual(built.payload.migrations[0].renames, { SFL: 'FIT INDIA' });
    assert.deepEqual(built.payload.migrations[0].introduced, ['MLDL']);

    // Unterminated quote in CSV must fail closed rather than silently parsing.
    fs.writeFileSync(
      path.join(assetsDir, 'subjects.csv'),
      'code,name\nADEC,"Unterminated quote\n',
    );
    assert.throws(
      () =>
        execFileSync(
          process.execPath,
          [
            SCRIPT,
            'build',
            '--sequence',
            '2',
            '--revision',
            '2026-odd-r2',
            '--assets',
            assetsDir,
            '--term-year',
            '2026',
            '--term-type',
            'ODD',
            '--term-start',
            '2026-07-28',
            '--term-end',
            '2026-11-20',
            '--migrations',
            migrationsPath,
            '--key',
            keyPath,
            '--out',
            outPath,
          ],
          { stdio: 'pipe' },
        ),
      /quote|csv/i,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CSV build and signed verification preserve the 8 AM column through 6 PM', () => {
  const { dir, keyPath, privateKey, spki } = makeTempFixture();
  try {
    const out = path.join(dir, 'bundle.json');
    const csv = path.join(dir, 'timetable.csv');
    const build = () => execFileSync(process.execPath,
      [SCRIPT, 'build', '--allow-default-term', '--assets', dir, '--key', keyPath, '--out', out], { stdio: 'pipe' });
    const verify = () => execFileSync(process.execPath,
      [SCRIPT, 'verify', out, '--pubkey', spki], { stdio: 'pipe' });
    fs.writeFileSync(path.join(dir, 'subjects.csv'), 'DS,Data Structures\n');
    fs.writeFileSync(path.join(dir, 'faculty.csv'), 'US,Unmesh Shukla\n');
    fs.writeFileSync(csv, ['8', '08:00', '8 AM', '8'].map((h, i) =>
      `Mon,${h},${[1, 2, 3, 10][i]},30${i},DS,1st Yr CSE-A,US,L,`).join('\n'));
    build();
    verify();
    const { payload } = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.deepEqual(payload.termHint, { year: 2027, type: 'EVEN', startDate: '2027-01-01', endDate: '2027-04-30' });
    assert.equal(payload.sequence, 2);
    assert.deepEqual(payload.migrations, []);
    assert.deepEqual(payload.bookings.map(b => [b.startHour, b.units]), [[8, 1], [8, 2], [8, 3], [8, 10]]);
    for (const [startHour, units] of [[7, 1], [8, 0], [8, 11], [17, 2]]) {
      fs.writeFileSync(csv, `Mon,${startHour},${units},303,DS,1st Yr CSE-A,US,L,`);
      assert.throws(build, /startHour|TimeGrid/);
      Object.assign(payload.bookings[0], { startHour, units });
      fs.writeFileSync(out, JSON.stringify(signBundle(payload, privateKey)));
      assert.throws(verify, /TimeGrid/);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
