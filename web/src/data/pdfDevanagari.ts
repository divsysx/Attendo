// Fontkit's Indic syllable matcher uses this runtime. Keep it with the optional font.
import 'regenerator-runtime/runtime.js';
import fontkit from '@pdf-lib/fontkit';
import type { PDFDocument } from 'pdf-lib';
import font from './fonts/NotoSansDevanagari-Regular.ttf?inline';

export function embedDevanagari(pdf: PDFDocument) {
  pdf.registerFontkit(fontkit);
  return pdf.embedFont(font, { subset: true });
}
