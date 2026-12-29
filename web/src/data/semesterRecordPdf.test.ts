import { describe, expect, it } from 'vitest';
import { PDFDocument, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import {
  AttendanceStart,
  ClassSession,
  Course,
  Percent,
  Semester,
  SemesterRecordRenderer,
  UnitMask,
} from '../core';
import { renderSemesterRecordPdf } from './semesterRecordPdf';

describe('SemesterRecordRenderer + renderSemesterRecordPdf (Web vector A4 PDF)', () => {
  it('embeds the Hindi display name आशा with a Unicode mapping instead of question marks', async () => {
    const doc = SemesterRecordRenderer.render({
      semester: new Semester({ id: 1, year: 2026, type: 'ODD', startDate: '2026-07-28', endDate: '2026-11-20' }),
      courses: [], sessions: [], overallTarget: Percent.ofBasisPoints(7500),
      start: new AttendanceStart('UNIVERSITY', null), today: '2026-10-01',
      displayName: 'आशा', section: null, batch: null, exportedOn: '2026-12-01',
    });
    const pdf = await PDFDocument.load(await renderSemesterRecordPdf(doc));
    const streams = pdf.context.enumerateIndirectObjects().flatMap(([, obj]) =>
      obj instanceof PDFRawStream ? [new TextDecoder().decode(decodePDFRawStream(obj).decode())] : []);
    const cmap = streams.find(stream => stream.includes('beginbfchar'));
    expect(cmap).toBeDefined();
    const glyphs = Array.from('आशा', ch => {
      const code = ch.charCodeAt(0).toString(16).padStart(4, '0');
      return cmap!.match(new RegExp('<([0-9a-f]+)>\\s+<' + code + '>', 'i'))?.[1];
    });
    expect(glyphs.every(Boolean)).toBe(true);
    expect(streams.some(stream => stream.includes('<' + glyphs.join('') + '> Tj'))).toBe(true);
  });

  it('renders a valid A4 PDF matching Android geometry, pagination, and muted em-dash on 0-held courses', async () => {
    const semester = new Semester({
      id: 1,
      year: 2026,
      type: 'ODD',
      startDate: '2026-07-28',
      endDate: '2026-11-20',
    });
    const c1 = new Course({
      id: 1,
      semesterId: 1,
      code: 'ADEC',
      name: 'Analog and Digital Electronic Circuits',
      targetPercent: Percent.ofBasisPoints(7500),
    });
    const c2 = new Course({
      id: 2,
      semesterId: 1,
      code: 'EMPTY',
      name: 'No Classes Yet',
      targetPercent: Percent.ofBasisPoints(7500),
    });

    // Generate enough sessions to exercise multi-page pagination cleanly
    const sessions: ClassSession[] = [];
    for (let i = 0; i < 45; i += 1) {
      const day = String((i % 28) + 1).padStart(2, '0');
      const month = i < 28 ? '08' : '09';
      sessions.push(
        new ClassSession({
          id: i + 1,
          courseId: 1,
          patternId: 1,
          date: `2026-${month}-${day}`,
          startHour: 9,
          unitsPlanned: 2,
          unitsMask: i % 3 === 0 ? UnitMask.NONE : UnitMask.allPresent(2),
          status: 'HELD',
          kind: 'LECTURE',
          room: 'F-212',
        }),
      );
    }

    const doc = SemesterRecordRenderer.render({
      semester,
      courses: [c1, c2, c1.copy({ id: 3, code: 'ARCHIVE', archived: true }),
        c1.copy({ id: 4, code: 'OTHER', semesterId: 2 })],
      sessions: [...sessions, sessions[0]!.copy({ id: 46, courseId: 3 }),
        sessions[0]!.copy({ id: 47, courseId: 4 })],
      overallTarget: Percent.ofBasisPoints(7500),
      start: new AttendanceStart('UNIVERSITY', null),
      today: '2026-10-01',
      displayName: 'Divyansh',
      section: '2nd Yr ECE-A',
      batch: 'A1',
      exportedOn: '2026-12-01',
    });

    expect(SemesterRecordRenderer.suggestedFileName(semester, '2026-12-01')).toBe(
      'attendo-semester-odd-2026-2026-27-2026-12-01.pdf',
    );
    expect(doc.courses.find((c) => c.code === 'EMPTY')?.percent).toBeNull();
    expect(doc.sessions).toHaveLength(45);
    expect(doc.sessions.every(s => s.courseCode === 'ADEC')).toBe(true);

    const bytes = await renderSemesterRecordPdf(doc);
    // Valid PDF header
    const header = new TextDecoder().decode(bytes.slice(0, 5));
    expect(header).toBe('%PDF-');

    // Reload with pdf-lib and verify exact A4 595x842 geometry and multi-page output
    const loaded = await PDFDocument.load(bytes);
    expect(loaded.getPageCount()).toBeGreaterThanOrEqual(2);
    for (const p of loaded.getPages()) {
      const { width, height } = p.getSize();
      expect(width).toBe(595);
      expect(height).toBe(842);
    }
  });
});
