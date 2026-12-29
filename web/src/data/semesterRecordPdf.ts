import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage, type RGB } from 'pdf-lib';
import type { IsoDate, Percent } from '../core/model';
import type {
  SemesterRecordCourseRow,
  SemesterRecordDoc,
  SemesterRecordSessionRow,
} from '../core/rollover/semesterRecordRenderer';

// Exact A4 portrait geometry matching Android `SemesterRecordPdf.kt` (72 pt/in)
const PAGE_WIDTH = 595;
const PAGE_HEIGHT = 842;
const MARGIN = 40;
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN * 2; // 515 pt
const BOTTOM_Y = PAGE_HEIGHT - MARGIN; // 802 pt
const FOOTER_Y = PAGE_HEIGHT - 20; // 822 pt

// Exact Monochrome Ink palette matching Android `SemesterRecordPdf.kt`
const INK = rgb(0x1a / 255, 0x1a / 255, 0x1a / 255);
const MUTED = rgb(0x5f / 255, 0x63 / 255, 0x68 / 255);
const RULE = rgb(0xda / 255, 0xdc / 255, 0xe0 / 255);
const GOOD = rgb(0x1b / 255, 0x7a / 255, 0x3e / 255);
const BAD = rgb(0xb3 / 255, 0x26 / 255, 0x1e / 255);

// Course table anchors (all relative to MARGIN = 40)
const COURSE_HEADER = 16;
const COURSE_ROW = 17;
const COL_CODE = MARGIN; // 40
const COL_CODE_WIDTH = 50;
const COL_NAME = MARGIN + 55; // 95
const COL_NAME_WIDTH = 275;
const COL_HELD_R = MARGIN + 380; // 420
const COL_ATT_R = MARGIN + 435; // 475
const COL_PCT_R = MARGIN + 475; // 515
const COL_TGT_R = MARGIN + CONTENT_WIDTH; // 555

// Session appendix anchors
const SESSION_HEADER = 16;
const SESSION_ROW = 16;
const S_DATE = MARGIN; // 40
const S_TIME = MARGIN + 90; // 130
const S_COURSE = MARGIN + 150; // 190
const S_COURSE_WIDTH = 110;
const S_HRS_R = MARGIN + 320; // 360
const S_ATT_R = MARGIN + 370; // 410
const S_STATUS = MARGIN + 375; // 415
const S_STATUS_WIDTH = 140;

const MONTHS_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

function formatDateDMMMYYYY(iso: IsoDate): string {
  const [y, m, d] = iso.split('-').map(Number);
  if (!y || !m || !d) return iso;
  return `${d} ${MONTHS_SHORT[m - 1] ?? m} ${y}`;
}

function displayPercent(percent: Percent | null): string {
  if (!percent) return '—';
  return `${percent.format(2)}%`;
}

// The PDF renderer itself is lazy. Fetch the font and shaping engine only for
// records that use Devanagari, then embed just the glyphs this document uses.
const devanagari = /\p{Script=Devanagari}/u;

function ellipsize(font: PDFFont, text: string, size: number, maxWidth: number): string {
  if (font.widthOfTextAtSize(text, size) <= maxWidth) return text;
  const ellipsis = '…';
  const ellipsisW = font.widthOfTextAtSize(ellipsis, size);
  let end = text.length;
  while (end > 0 && font.widthOfTextAtSize(text.slice(0, end), size) + ellipsisW > maxWidth) {
    end -= 1;
  }
  return end > 0 ? `${text.slice(0, end)}${ellipsis}` : ellipsis;
}

interface TextStyle {
  readonly font: PDFFont;
  readonly size: number;
  readonly color: RGB;
  readonly lineHeight: number;
  readonly ascent: number;
}

function makeStyle(font: PDFFont, size: number, color: RGB): TextStyle {
  const lineHeight = font.heightAtSize(size, { descender: true });
  const ascent = font.heightAtSize(size, { descender: false });
  return { font, size, color, lineHeight, ascent };
}

/**
 * Renders [SemesterRecordDoc] into a true vector A4 PDF (`Uint8Array`) matching
 * Android's `SemesterRecordPdf.kt` pixel-for-pixel, with zero browser print headers/URLs.
 */
export async function renderSemesterRecordPdf(doc: SemesterRecordDoc): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(doc.title);
  pdf.setCreator('Attendo');
  pdf.setProducer('Attendo');

  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);

  const customText = [
    doc.displayName, doc.section, doc.batch,
    ...doc.courses.flatMap(row => [row.name, row.code]),
    ...doc.sessions.map(row => row.courseCode),
  ];
  const noto = customText.some(text => text && devanagari.test(text))
    ? await (await import('./pdfDevanagari')).embedDevanagari(pdf) : null;
  const latinChars = new Set(regular.getCharacterSet());
  const notoChars = new Set(noto?.getCharacterSet());

  function textRun(text: string, style: TextStyle, width?: number) {
    const font = noto && devanagari.test(text) ? noto : style.font;
    const chars = font === noto ? notoChars : latinChars;
    const safe = Array.from(text, ch => chars.has(ch.codePointAt(0)!) ? ch : '?').join('');
    return { font, value: width === undefined ? safe : ellipsize(font, safe, style.size, width) };
  }

  const styles = {
    title: makeStyle(bold, 20, INK),
    subhead: makeStyle(regular, 14, INK),
    heading: makeStyle(bold, 13, INK),
    body: makeStyle(regular, 11, INK),
    bodyBold: makeStyle(bold, 11, INK),
    muted: makeStyle(regular, 11, MUTED),
    good: makeStyle(regular, 11, GOOD),
    bad: makeStyle(regular, 11, BAD),
    goodBig: makeStyle(bold, 26, GOOD),
    badBig: makeStyle(bold, 26, BAD),
    mutedBig: makeStyle(bold, 26, MUTED),
    small: makeStyle(regular, 8, MUTED),
  };

  let pageNumber = 1;
  let page: PDFPage = pdf.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
  let y = MARGIN;

  const toPdfY = (topDownY: number): number => PAGE_HEIGHT - topDownY;

  function drawLeft(text: string, x: number, baselineTopDownY: number, style: TextStyle, width?: number): void {
    const { font, value: safe } = textRun(text, style, width);
    page.drawText(safe, {
      x,
      y: toPdfY(baselineTopDownY),
      size: style.size,
      font,
      color: style.color,
    });
  }

  function drawRight(text: string, rightX: number, baselineTopDownY: number, style: TextStyle): void {
    const { font, value: safe } = textRun(text, style);
    const width = font.widthOfTextAtSize(safe, style.size);
    page.drawText(safe, {
      x: rightX - width,
      y: toPdfY(baselineTopDownY),
      size: style.size,
      font,
      color: style.color,
    });
  }

  function drawFooter(): void {
    drawRight(`Attendo · page ${pageNumber}`, MARGIN + CONTENT_WIDTH, FOOTER_Y, styles.small);
  }

  function newPage(): void {
    drawFooter();
    pageNumber += 1;
    page = pdf.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
    y = MARGIN;
  }

  function ensureSpace(needed: number): void {
    if (y + needed > BOTTOM_Y) {
      newPage();
    }
  }

  function gap(pt: number): void {
    y += pt;
  }

  function ruleLine(): void {
    ensureSpace(10);
    const pdfY = toPdfY(y);
    page.drawLine({
      start: { x: MARGIN, y: pdfY },
      end: { x: MARGIN + CONTENT_WIDTH, y: pdfY },
      thickness: 1,
      color: RULE,
    });
    y += 8;
  }

  function writeLine(text: string, style: TextStyle): void {
    ensureSpace(style.lineHeight);
    drawLeft(text, MARGIN, y + style.ascent, style);
    y += style.lineHeight;
  }

  function heading(text: string): void {
    gap(4);
    ensureSpace(styles.heading.lineHeight + 24);
    drawLeft(text, MARGIN, y + styles.heading.ascent, styles.heading);
    y += styles.heading.lineHeight;
    gap(2);
  }

  function fact(label: string, value: string): void {
    const lh = Math.max(styles.muted.lineHeight, styles.body.lineHeight);
    ensureSpace(lh);
    const baseline = y + styles.body.ascent;
    drawLeft(label, MARGIN, baseline, styles.muted);
    drawRight(value, MARGIN + CONTENT_WIDTH, baseline, styles.body);
    y += lh + 2;
  }

  function courseHeader(): void {
    ensureSpace(COURSE_HEADER + 4 + COURSE_ROW);
    const baseline = y + (COURSE_HEADER - styles.muted.lineHeight) / 2 + styles.muted.ascent;
    drawLeft('Code', COL_CODE, baseline, styles.muted);
    drawLeft('Course', COL_NAME, baseline, styles.muted);
    drawRight('Held', COL_HELD_R, baseline, styles.muted);
    drawRight('Att.', COL_ATT_R, baseline, styles.muted);
    drawRight('%', COL_PCT_R, baseline, styles.muted);
    drawRight('Target', COL_TGT_R, baseline, styles.muted);
    y += COURSE_HEADER;
    page.drawLine({
      start: { x: MARGIN, y: toPdfY(y) },
      end: { x: MARGIN + CONTENT_WIDTH, y: toPdfY(y) },
      thickness: 1,
      color: RULE,
    });
    y += 4;
  }

  function courseTable(courses: readonly SemesterRecordCourseRow[]): void {
    courseHeader();
    for (const row of courses) {
      if (y + COURSE_ROW > BOTTOM_Y) {
        newPage();
        courseHeader();
      }
      const baseline = y + (COURSE_ROW - styles.body.lineHeight) / 2 + styles.body.ascent;
      drawLeft(row.code, COL_CODE, baseline, styles.bodyBold, COL_CODE_WIDTH);
      drawLeft(row.name, COL_NAME, baseline, styles.body, COL_NAME_WIDTH);
      drawRight(String(row.unitsHeld), COL_HELD_R, baseline, styles.body);
      drawRight(String(row.unitsAttended), COL_ATT_R, baseline, styles.body);
      const pctStyle =
        row.percent === null ? styles.muted : row.meetsTarget ? styles.good : styles.bad;
      drawRight(displayPercent(row.percent), COL_PCT_R, baseline, pctStyle);
      drawRight(displayPercent(row.target), COL_TGT_R, baseline, styles.muted);
      y += COURSE_ROW;
    }
  }

  function sessionHeader(): void {
    ensureSpace(SESSION_HEADER + 4 + SESSION_ROW);
    const baseline = y + (SESSION_HEADER - styles.muted.lineHeight) / 2 + styles.muted.ascent;
    drawLeft('Date', S_DATE, baseline, styles.muted);
    drawLeft('Time', S_TIME, baseline, styles.muted);
    drawLeft('Course', S_COURSE, baseline, styles.muted);
    drawRight('Planned', S_HRS_R, baseline, styles.muted);
    drawRight('Att.', S_ATT_R, baseline, styles.muted);
    drawLeft('Status', S_STATUS, baseline, styles.muted);
    y += SESSION_HEADER;
    page.drawLine({
      start: { x: MARGIN, y: toPdfY(y) },
      end: { x: MARGIN + CONTENT_WIDTH, y: toPdfY(y) },
      thickness: 1,
      color: RULE,
    });
    y += 4;
  }

  function sessionTable(sessions: readonly SemesterRecordSessionRow[]): void {
    sessionHeader();
    for (const row of sessions) {
      if (y + SESSION_ROW > BOTTOM_Y) {
        newPage();
        sessionHeader();
      }
      const baseline = y + (SESSION_ROW - styles.body.lineHeight) / 2 + styles.body.ascent;
      drawLeft(formatDateDMMMYYYY(row.date), S_DATE, baseline, styles.body);
      drawLeft(`${String(row.startHour).padStart(2, '0')}:00`, S_TIME, baseline, styles.body);
      drawLeft(row.courseCode, S_COURSE, baseline, styles.body, S_COURSE_WIDTH);
      drawRight(String(row.unitsPlanned), S_HRS_R, baseline, styles.body);
      drawRight(String(row.unitsAttended), S_ATT_R, baseline, styles.body);
      drawLeft(row.statusLabel, S_STATUS, baseline, styles.muted, S_STATUS_WIDTH);
      y += SESSION_ROW;
    }
  }

  // 1. Header block
  writeLine(doc.title, styles.title);
  if (doc.displayName) {
    writeLine(doc.displayName, styles.subhead);
  }
  gap(6);
  fact('Semester', doc.semesterLabel);
  fact('Semester dates', doc.dateRange);
  fact('Exported', formatDateDMMMYYYY(doc.exportedOn));
  if (doc.section) fact('Section', doc.section);
  if (doc.batch) fact('Batch', doc.batch);
  gap(4);
  ruleLine();

  // 2. Overall attendance block
  heading('Overall attendance');
  const overallStyle =
    doc.overallPercent === null
      ? styles.mutedBig
      : doc.overallMeetsTarget
        ? styles.goodBig
        : styles.badBig;
  writeLine(displayPercent(doc.overallPercent), overallStyle);
  gap(2);
  fact('Target', displayPercent(doc.target));
  fact('Hours held', String(doc.overallUnitsHeld));
  fact('Hours attended', String(doc.overallUnitsAttended));
  gap(4);
  ruleLine();

  // 3. Courses block
  heading('Courses');
  if (doc.courses.length === 0) {
    writeLine('No courses held any classes this semester.', styles.body);
  } else {
    courseTable(doc.courses);
  }
  gap(6);

  // 4. Class history appendix
  if (doc.sessions.length > 0) {
    ruleLine();
    heading('Class history');
    sessionTable(doc.sessions);
  }

  drawFooter();
  return pdf.save();
}
