import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  AcademicCalendar,
  AttendanceWindow,
  ClassSession,
  Course,
  Percent,
  Semester,
  SessionPattern,
  UnitMask,
} from '../model';
import {
  AttendanceCsv,
  BackupCodec,
  BackupMessages,
  BackupPreferences,
  BackupSnapshot,
  CanonicalJson,
  type BackupProblem,
} from './index';

const here = dirname(fileURLToPath(import.meta.url));
const fixturesDir = resolve(here, '..', '..', '..', '..', 'fixtures', 'backup');

interface GoldenEntry {
  file: string;
  expect: 'accept' | 'reject';
  originalFormatVersion?: number;
  rejection?: string;
  direction?: 'future' | 'retired';
  summary?: {
    courses: number;
    patterns: number;
    sessions: number;
    semesters: number;
    coursesWithSemester: number;
    unitsHeld: number;
    unitsAttended: number;
  };
}

interface GoldenIndex {
  fixtures: GoldenEntry[];
}

function readFixture(name: string): string {
  return readFileSync(resolve(fixturesDir, name), 'utf8');
}

const goldenIndex: GoldenIndex = JSON.parse(readFixture('index.json'));

function problemMatchesCategory(
  problem: BackupProblem,
  category: string,
  direction?: 'future' | 'retired',
): boolean {
  switch (category) {
    case 'notJson':
      return problem.kind === 'NotJson';
    case 'notABackup':
      return problem.kind === 'NotABackup';
    case 'unsupportedFormatVersion':
      if (problem.kind !== 'UnsupportedFormatVersion') return false;
      if (direction === 'future') return problem.found > problem.supportedMax;
      if (direction === 'retired') return problem.found < problem.supportedMin;
      return true;
    case 'unknownChecksumAlgorithm':
      return problem.kind === 'UnknownChecksumAlgorithm';
    case 'checksumMismatch':
      return problem.kind === 'ChecksumMismatch';
    case 'malformedField':
      return problem.kind === 'MalformedField';
    case 'danglingReference':
      return problem.kind === 'DanglingReference';
    case 'duplicateReference':
      return problem.kind === 'DuplicateReference';
    case 'invalidValue':
      return problem.kind === 'InvalidValue';
    case 'brokenReschedule':
      return problem.kind === 'BrokenReschedule';
    default:
      return false;
  }
}

describe('CanonicalJson', () => {
  it('sorts object keys recursively in UTF-16 code-unit order without whitespace', () => {
    const raw = `
      {
        "z": 1,
        "a": { "d": true, "b": "hello", "c": [3, 1, 2] },
        "B": null
      }
    `;
    expect(CanonicalJson.canonicalizeText(raw)).toBe(
      '{"B":null,"a":{"b":"hello","c":[3,1,2],"d":true},"z":1}',
    );
  });

  it('preserves raw numeric tokens verbatim (75.0, 1e3, 0.50)', () => {
    const raw = '{"n": 7500, "e": 1e3, "f": 0.50, "g": 75.0}';
    expect(CanonicalJson.canonicalizeText(raw)).toBe('{"e":1e3,"f":0.50,"g":75.0,"n":7500}');
  });
});

describe('BackupCodec golden fixture suite (all 18 files)', () => {
  it('index.json contains all 18 golden fixtures', () => {
    expect(goldenIndex.fixtures).toHaveLength(18);
  });

  for (const entry of goldenIndex.fixtures) {
    if (entry.expect === 'accept') {
      it(`accepts golden fixture: ${entry.file}`, async () => {
        const result = await BackupCodec.decode(readFixture(entry.file));
        expect(result.ok, result.ok ? '' : result.diagnostics).toBe(true);
        if (!result.ok) return;

        const { meta, snapshot } = result.backup;
        expect(meta.originalFormatVersion).toBe(entry.originalFormatVersion);
        expect(meta.formatVersion).toBe(BackupCodec.FORMAT_VERSION);

        const expected = entry.summary!;
        expect(snapshot.courses).toHaveLength(expected.courses);
        expect(snapshot.patterns).toHaveLength(expected.patterns);
        expect(snapshot.sessions).toHaveLength(expected.sessions);
        expect(snapshot.semesters).toHaveLength(expected.semesters);
        expect(snapshot.courses.filter((c) => c.semesterId !== null)).toHaveLength(
          expected.coursesWithSemester,
        );
        const held = snapshot.sessions.filter((s) => s.status === 'HELD');
        expect(held.reduce((s, x) => s + x.unitsPlanned, 0)).toBe(expected.unitsHeld);
        expect(held.reduce((s, x) => s + x.unitsAttended, 0)).toBe(expected.unitsAttended);
      });
    } else {
      it(`rejects golden fixture: ${entry.file} (${entry.rejection})`, async () => {
        const result = await BackupCodec.decode(readFixture(entry.file));
        expect(result.ok).toBe(false);
        if (result.ok) return;

        expect(
          result.problems.some((p) =>
            problemMatchesCategory(p, entry.rejection!, entry.direction),
          ),
          `Expected ${entry.rejection}, got: ${result.diagnostics}`,
        ).toBe(true);

        // Digit-free, human-readable userMessage & userHint
        expect(/\d/.test(result.userMessage)).toBe(false);
        expect(/\d/.test(result.userHint)).toBe(false);
      });
    }
  }
});

describe('BackupCodec round-trip, symmetric reschedule normalization & BackupMessages', () => {
  it('round-trips a full snapshot and normalizes asymmetric reschedules symmetrically', async () => {
    const sem = new Semester({
      id: 99,
      year: 2026,
      type: 'ODD',
      startDate: '2026-07-28',
      endDate: '2026-11-20',
    });
    const course = new Course({
      id: 42,
      name: 'Signals',
      code: 'ADEC',
      targetPercent: Percent.ofBasisPoints(7525),
      semesterId: 99,
    });
    const pat = new SessionPattern({
      id: 7,
      courseId: 42,
      dayOfWeek: 'MONDAY',
      startHour: 9,
      units: 2,
      room: '204',
      effectiveFrom: '2026-07-28',
    });
    // One-sided broken reschedule link gets stripped cleanly by normalised()
    const s1 = new ClassSession({
      id: 100,
      courseId: 42,
      patternId: 7,
      date: '2026-08-03',
      startHour: 9,
      unitsPlanned: 2,
      unitsMask: UnitMask.NONE,
      status: 'CANCELLED',
      cancellationReason: 'RESCHEDULED',
      movedToSessionId: 999, // missing target
    });
    const snapshot = new BackupSnapshot({
      semesters: [sem],
      courses: [course],
      patterns: [pat],
      sessions: [s1],
      calendar: AcademicCalendar.DEFAULT_2026_27,
      preferences: new BackupPreferences({
        displayName: 'Divyansh',
        section: '2nd Yr ECE-A',
        batch: 'A1',
      }),
    });

    const encoded = await BackupCodec.encode(snapshot, '1.0', 1, '2026-08-19T09:30:00Z');
    const decoded = await BackupCodec.decode(encoded);
    expect(decoded.ok, decoded.ok ? '' : decoded.diagnostics).toBe(true);
    if (!decoded.ok) return;

    expect(decoded.backup.snapshot.courses[0]?.targetPercent.basisPoints).toBe(7525);
    expect(decoded.backup.snapshot.sessions[0]?.movedToSessionId).toBeNull();
    expect(BackupMessages.NOT_A_BACKUP).toBe("That file isn't a valid Attendo backup.");
  });
});

describe('AttendanceCsv', () => {
  it('prepends UTF-8 BOM, neutralizes formula triggers, and supports semester-scoped export', () => {
    const sem = new Semester({
      id: 1,
      year: 2026,
      type: 'ODD',
      startDate: '2026-07-28',
      endDate: '2026-11-20',
    });
    const active = new Course({
      id: 1,
      name: '=HYPERLINK("http://evil")',
      code: '+ADEC',
      semesterId: 1,
    });
    const archived = new Course({
      id: 2,
      name: 'Old Subject',
      code: 'OLD',
      semesterId: 1,
      archived: true,
    });
    const s1 = new ClassSession({
      id: 1,
      courseId: 1,
      patternId: 1,
      date: '2026-08-03',
      startHour: 9,
      unitsPlanned: 2,
      unitsMask: UnitMask.of(0),
      status: 'HELD',
      room: '-204',
      note: '@cmd',
    });
    const s2 = new ClassSession({
      id: 2,
      courseId: 2,
      patternId: null,
      date: '2026-08-03',
      startHour: 11,
      unitsPlanned: 1,
      unitsMask: UnitMask.allPresent(1),
      status: 'HELD',
    });

    const snap = new BackupSnapshot({
      semesters: [sem],
      courses: [active, archived],
      sessions: [s1, s2],
    });

    const csv = AttendanceCsv.exportForSemester(snap, sem, new AttendanceWindow('2026-08-01', '2026-08-31'));
    expect(csv.startsWith('\uFEFF')).toBe(true);
    const lines = csv.slice(1).trim().split('\n');
    expect(lines).toHaveLength(2); // header + 1 active session (archived excluded)
    expect(lines[1]).toContain("'+ADEC");
    expect(lines[1]).toContain("\"'=HYPERLINK(\"\"http://evil\"\")\"");
    expect(lines[1]).toContain("'-204");
    expect(lines[1]).toContain("'@cmd");
  });
});
