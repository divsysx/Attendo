import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { AcademicCalendar, RecurringSaturdays } from '../model';
import { SectionSeeder, TimetableCsv, TimetableMigration } from '../engine';
import { CanonicalJson, TimetableBundleCodec } from './index';

const here = dirname(fileURLToPath(import.meta.url));
const latestBundlePath = resolve(here, '..', '..', '..', '..', 'timetables', 'latest.json');

function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64');
}

function p1363ToDer(raw: Uint8Array): Uint8Array {
  function encodeInt(slice: Uint8Array): Uint8Array {
    let start = 0;
    while (start < slice.length - 1 && slice[start] === 0) start++;
    const trimmed = slice.subarray(start);
    const needsZeroPad = (trimmed[0]! & 0x80) !== 0;
    const len = trimmed.length + (needsZeroPad ? 1 : 0);
    const out = new Uint8Array(len + 2);
    out[0] = 0x02;
    out[1] = len;
    if (needsZeroPad) {
      out[2] = 0x00;
      out.set(trimmed, 3);
    } else {
      out.set(trimmed, 2);
    }
    return out;
  }
  const r = encodeInt(raw.subarray(0, 32));
  const s = encodeInt(raw.subarray(32, 64));
  const seqLen = r.length + s.length;
  const header = seqLen >= 128 ? new Uint8Array([0x30, 0x81, seqLen]) : new Uint8Array([0x30, seqLen]);
  const out = new Uint8Array(header.length + seqLen);
  out.set(header, 0);
  out.set(r, header.length);
  out.set(s, header.length + r.length);
  return out;
}

async function generateTestKeyPair(): Promise<{ privateKey: CryptoKey; spkiBase64: string }> {
  const kp = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  );
  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey));
  return { privateKey: kp.privateKey, spkiBase64: toBase64(spki) };
}

async function signPayloadP1363(payloadJson: string, privateKey: CryptoKey): Promise<Uint8Array> {
  const canonical = CanonicalJson.canonicalizeText(payloadJson);
  const sigBuf = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    privateKey,
    new TextEncoder().encode(canonical),
  );
  return new Uint8Array(sigBuf);
}

function samplePayload(overrides?: { sequence?: number; bookingsJson?: string }): string {
  return JSON.stringify({
    sequence: overrides?.sequence ?? 1,
    revision: '2026-odd-r1',
    publishedAt: '2026-09-17T00:00:00Z',
    termHint: {
      year: 2026,
      type: 'ODD',
      startDate: '2026-07-28',
      endDate: '2026-11-20',
    },
    stemExceptions: ['ECA-A', 'ECA-B'],
    recurringSaturdaySections: ['1st Yr CSE-A', '4th Yr EE'],
    migrations: [
      {
        sequence: 1,
        effectiveFrom: '2026-09-17',
        renames: { SFL: 'FIT INDIA' },
        introduced: ['MLDL', 'DE'],
      },
    ],
    subjects: { ADEC: 'Analog and Digital Electronic Circuits' },
    faculty: { RHS: 'Dr. R.H. Sharma' },
    bookings: overrides?.bookingsJson
      ? JSON.parse(overrides.bookingsJson)
      : [
          {
            day: 'MON',
            startHour: 9,
            units: 2,
            room: '204',
            subject: 'ADEC',
            section: '2nd Yr CSE-A',
            faculty: 'RHS',
            kind: 'L',
            batch: null,
          },
        ],
  });
}

function wrapEnvelope(payloadJson: string, sigBase64: string): string {
  return `{"format":"attendo-timetable","schemaVersion":1,"signature":{"algorithm":"ecdsa-p256-sha256","value":"${sigBase64}"},"payload":${payloadJson}}`;
}

describe('TimetableBundleCodec', () => {
  it('uses signed Saturday dates on fresh and upgraded installs and preserves early manual dates', async () => {
    const section = '2nd Yr CSE-A';
    const { privateKey, spkiBase64 } = await generateTestKeyPair();
    const data = JSON.parse(samplePayload({ sequence: 2 }));
    data.bookings[0].day = 'SAT';
    data.saturdayEffectiveFrom = { [section]: '2026-10-15' };
    const payload = JSON.stringify(data);
    const sig = await signPayloadP1363(payload, privateKey);
    const result = await TimetableBundleCodec.decodeAndVerify(wrapEnvelope(payload, toBase64(sig)), spkiBase64);
    if (!result.valid) throw new Error(result.reason);
    const base = new AcademicCalendar({
      termStart: '2026-07-28', termEnd: '2026-11-20',
      workingSaturdays: ['2026-10-03', '2026-09-26'], holidays: ['2026-09-26'],
    });
    for (const saturdayTransitions of [undefined, new Map([[section, '2026-10-05']])]) {
      const cal = TimetableMigration.calendarForSection(base, section, { ...result.bundle, saturdayTransitions });
      expect(cal.isTeachingDay('2026-09-26')).toBe(false);
      expect(cal.isTeachingDay('2026-10-03')).toBe(true);
      expect(cal.isTeachingDay('2026-10-10')).toBe(false);
      expect(cal.isTeachingDay('2026-10-17')).toBe(true);
    }
  });

  it('verifies the live signed ../timetables/latest.json with the pinned SPKI public key', async () => {
    const raw = readFileSync(latestBundlePath, 'utf8');
    const result = await TimetableBundleCodec.decodeAndVerify(raw);
    expect(result.valid, result.valid ? '' : result.reason).toBe(true);
    if (!result.valid) return;

    const { bundle } = result;
    expect(bundle.sequence).toBe(2);
    expect(bundle.migrations).toEqual([]);
    expect(bundle.revision).toBe('2027-even-r1');
    expect(bundle.termHint?.year).toBe(2027);
    expect(bundle.termHint?.type).toBe('EVEN');
    expect(bundle.termHint?.startDate).toBe(AcademicCalendar.DEFAULT_2026_27.termStart);
    expect(bundle.termHint?.endDate).toBe(AcademicCalendar.DEFAULT_2026_27.termEnd);
    expect(bundle.recurringSaturdaySections).toEqual(RecurringSaturdays.sectionsOf(bundle.bookings));
    expect(bundle.stemExceptions).toEqual(new Set(['M-II', 'VM-I', 'EF-II', 'EVS-I', 'EM-II', 'AEW-II']));
    const csv = readFileSync(resolve(here, '../../../../app/src/main/assets/timetable.csv'), 'utf8');
    const imported = TimetableCsv.parse(csv);
    expect(imported.problems).toEqual([]);
    expect(TimetableCsv.mergeAdjacent(imported.bookings)).toEqual(bundle.bookings);
    expect(bundle.bookings.filter(b => b.startHour === 8)).toHaveLength(25);
    const stems = new Set(bundle.bookings.map(b => SectionSeeder.baseCode(b.subject, bundle.subjects, bundle.stemExceptions)));
    expect(stems.size).toBe(47);
    for (const code of stems) expect(bundle.subjects.exactNameOf(code)).not.toBeNull();
  });

  it('accepts both raw 64-byte IEEE P1363 and ASN.1 DER signatures', async () => {
    const { privateKey, spkiBase64 } = await generateTestKeyPair();
    const payload = samplePayload({ sequence: 2 });
    const p1363 = await signPayloadP1363(payload, privateKey);
    const der = p1363ToDer(p1363);

    const resP1363 = await TimetableBundleCodec.decodeAndVerify(
      wrapEnvelope(payload, toBase64(p1363)),
      spkiBase64,
    );
    expect(resP1363.valid, resP1363.valid ? '' : resP1363.reason).toBe(true);

    const resDer = await TimetableBundleCodec.decodeAndVerify(
      wrapEnvelope(payload, toBase64(der)),
      spkiBase64,
    );
    expect(resDer.valid, resDer.valid ? '' : resDer.reason).toBe(true);
  });

  it('rejects tampered payload, wrong key, sequence downgrade, and out-of-grid bookings', async () => {
    const signer = await generateTestKeyPair();
    const other = await generateTestKeyPair();
    const payload = samplePayload({ sequence: 2 });
    const sig = toBase64(await signPayloadP1363(payload, signer.privateKey));

    // Tampered payload
    const tampered = await TimetableBundleCodec.decodeAndVerify(
      wrapEnvelope(payload.replace('204', '999'), sig),
      signer.spkiBase64,
    );
    expect(tampered.valid).toBe(false);

    // Wrong key
    const wrongKey = await TimetableBundleCodec.decodeAndVerify(
      wrapEnvelope(payload, sig),
      other.spkiBase64,
    );
    expect(wrongKey.valid).toBe(false);

    // Sequence downgrade
    const downgrade = await TimetableBundleCodec.decodeAndVerify(
      wrapEnvelope(payload, sig),
      signer.spkiBase64,
      3,
    );
    expect(downgrade.valid).toBe(false);

    // Booking outside TimeGrid (17 + 2h = 19 > 18)
    const badGridPayload = samplePayload({
      bookingsJson: JSON.stringify([
        {
          day: 'MON',
          startHour: 17,
          units: 2,
          room: '204',
          subject: 'ADEC',
          section: '2nd Yr CSE-A',
        },
      ]),
    });
    const badGridSig = toBase64(await signPayloadP1363(badGridPayload, signer.privateKey));
    const badGrid = await TimetableBundleCodec.decodeAndVerify(
      wrapEnvelope(badGridPayload, badGridSig),
      signer.spkiBase64,
    );
    expect(badGrid.valid).toBe(false);
  });
});
