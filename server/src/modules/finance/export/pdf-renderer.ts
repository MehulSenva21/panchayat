import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import PDFDocument from 'pdfkit';
import { pdfValue } from './format';
import {
  type Bilingual,
  type ReportColumn,
  type ReportDocument,
  type ReportSection,
  TOTAL,
} from './report-model';
import { graphemes, scriptRuns } from './text-runs';

/**
 * PDF reports (A4) with pdfkit. Noto Sans for Latin text, digits and ₹; Noto Sans Gujarati for Gujarati, shaped by
 * fontkit. Every page repeats the table header and carries a footer with the report ID, generation time, coverage
 * label (public: published records only; admin: internal) and "page X of Y".
 */
const FONT_DIR = join(__dirname, '..', '..', '..', 'assets', 'fonts');

type FontKey = 'latin' | 'latinBold' | 'gujarati' | 'gujaratiBold';
const FONT_FILES: Record<FontKey, string> = {
  latin: 'NotoSans-Regular.ttf',
  latinBold: 'NotoSans-Bold.ttf',
  gujarati: 'NotoSansGujarati-Regular.ttf',
  gujaratiBold: 'NotoSansGujarati-Bold.ttf',
};
let fontCache: Record<FontKey, Buffer> | null = null;
function fonts(): Record<FontKey, Buffer> {
  fontCache ??= Object.fromEntries(
    Object.entries(FONT_FILES).map(([key, file]) => [key, readFileSync(join(FONT_DIR, file))]),
  ) as Record<FontKey, Buffer>;
  return fontCache;
}

const COLOR = {
  text: '#1f2933',
  muted: '#52606d',
  accent: '#0b4f6c',
  rule: '#cbd2d9',
  headerFill: '#e4ecf2',
  zebra: '#f5f7fa',
  totalFill: '#e9eef3',
};
const MARGIN = 36;
const FOOTER_SPACE = 30;
const BODY = 7.5;
const PAD_X = 3;
const PAD_Y = 2.5;
/** Noto Sans Gujarati looks smaller than Noto Sans at the same size; scaled so both read alike. */
const GUJARATI_SCALE = 1.1;
/** Baseline below the top of a line, in ems (runs of both fonts share it). */
const BASELINE = 1.08;

interface Style {
  size: number;
  bold?: boolean;
  color?: string;
}

class Writer {
  readonly doc: PDFKit.PDFDocument;

  constructor(doc: PDFKit.PDFDocument) {
    this.doc = doc;
  }

  private font(gujarati: boolean, bold: boolean | undefined): FontKey {
    return gujarati ? (bold ? 'gujaratiBold' : 'gujarati') : bold ? 'latinBold' : 'latin';
  }

  lineHeight(size: number): number {
    return size * 1.45;
  }

  private use(gujarati: boolean, style: Style) {
    this.doc
      .font(this.font(gujarati, style.bold))
      .fontSize(gujarati ? style.size * GUJARATI_SCALE : style.size);
  }

  width(text: string, style: Style): number {
    let w = 0;
    for (const run of scriptRuns(text)) {
      this.use(run.gujarati, style);
      w += this.doc.widthOfString(run.text);
    }
    return w;
  }

  /** Greedy word wrap within `width`; over-long words are broken between whole characters. */
  wrap(text: string, width: number, style: Style): string[] {
    const lines: string[] = [];
    for (const paragraph of text.split('\n')) {
      let line = '';
      for (const token of paragraph.split(/(\s+)/).filter((t) => t.length > 0)) {
        if (/^\s+$/.test(token)) {
          if (line !== '') line += token;
          continue;
        }
        if (this.width(line + token, style) <= width) {
          line += token;
          continue;
        }
        if (line.trim() !== '') lines.push(line.trimEnd());
        line = '';
        if (this.width(token, style) <= width) {
          line = token;
          continue;
        }
        // A single word wider than the cell: break it between whole characters.
        for (const g of graphemes(token)) {
          if (line !== '' && this.width(line + g, style) > width) {
            lines.push(line);
            line = '';
          }
          line += g;
        }
      }
      lines.push(line.trimEnd());
    }
    return lines;
  }

  /** One line at (x, y), aligned within `width`. */
  line(text: string, x: number, y: number, width: number, style: Style, align: 'left' | 'right' | 'center') {
    const w = this.width(text, style);
    let cx = align === 'right' ? x + width - w : align === 'center' ? x + (width - w) / 2 : x;
    this.doc.fillColor(style.color ?? COLOR.text);
    const baseline = y + style.size * BASELINE;
    for (const run of scriptRuns(text)) {
      this.use(run.gujarati, style);
      // Shaped Gujarati glyphs are in visual order (reph, i-sign); ActualText keeps copy / search in logical order.
      if (run.gujarati) this.doc.markContent('Span', { actual: run.text, lang: 'gu-IN' });
      this.doc.text(run.text, cx, baseline, { lineBreak: false, baseline: 'alphabetic' });
      if (run.gujarati) this.doc.endMarkedContent();
      cx += this.doc.widthOfString(run.text);
    }
  }

  /** Wrapped paragraph; returns the height used. */
  paragraph(
    text: string,
    x: number,
    y: number,
    width: number,
    style: Style,
    align: 'left' | 'right' = 'left',
  ) {
    const lines = this.wrap(text, width, style);
    lines.forEach((l, i) => this.line(l, x, y + i * this.lineHeight(style.size), width, style, align));
    return lines.length * this.lineHeight(style.size);
  }
}

interface Layout {
  x: number;
  /** Table width: the full content width, or less for narrow tables (label / amount lists). */
  width: number;
  widths: number[];
  /** Body font size of this table (smaller for very wide tables). */
  size: number;
}

/**
 * Column widths: each column gets at least its minimum (amounts, counts and dates are never wrapped; text keeps its
 * longest word whole up to a cap), the rest of the width is shared by the relative weights. If even the minimums do
 * not fit, they are scaled down together.
 */
export function columnWidths(weights: number[], mins: number[], width: number): number[] {
  const fixed = new Set<number>();
  for (let pass = 0; pass < weights.length; pass++) {
    const remaining = width - [...fixed].reduce((sum, i) => sum + mins[i], 0);
    const free = weights.reduce((sum, w, i) => sum + (fixed.has(i) ? 0 : w), 0);
    let changed = false;
    weights.forEach((w, i) => {
      if (!fixed.has(i) && (free === 0 ? 0 : (w / free) * remaining) < mins[i]) {
        fixed.add(i);
        changed = true;
      }
    });
    if (!changed) break;
  }
  const minTotal = mins.reduce((a, b) => a + b, 0);
  if (minTotal >= width) return mins.map((m) => (m / minTotal) * width);
  const remaining = width - [...fixed].reduce((sum, i) => sum + mins[i], 0);
  const free = weights.reduce((sum, w, i) => sum + (fixed.has(i) ? 0 : w), 0);
  return weights.map((w, i) => (fixed.has(i) ? mins[i] : (w / free) * remaining));
}

function isNumeric(c: ReportColumn): boolean {
  return c.kind === 'money' || c.kind === 'int' || c.kind === 'percent';
}

/** Values that must stay on one line. */
function isAtomic(c: ReportColumn): boolean {
  return isNumeric(c) || c.kind === 'date' || c.kind === 'month' || c.kind === 'datetime';
}

/** Longest word kept whole in a text column (pt); longer words may break. */
const MAX_WORD_WIDTH = 72;
/** Rows sampled for word widths (amounts and dates are measured on every row). */
const WORD_SAMPLE_ROWS = 1000;

export function renderPdf(report: ReportDocument): Promise<Buffer> {
  const maxColumns = Math.max(...report.sections.map((s) => s.columns.filter((c) => !c.csvOnly).length));
  const landscape = maxColumns > 7;
  const doc = new PDFDocument({
    size: 'A4',
    layout: landscape ? 'landscape' : 'portrait',
    margins: { top: MARGIN, bottom: MARGIN, left: MARGIN, right: MARGIN },
    bufferPages: true,
    autoFirstPage: true,
    lang: report.lang === 'gu' ? 'gu-IN' : 'en-IN',
    info: {
      Title: `${report.title.en} / ${report.title.gu}`,
      Author: 'Digital Gram Panchayat Transparency Platform',
      Subject: report.audience === 'PUBLIC' ? 'Published records only' : 'Internal financial report',
      Keywords: `finance, ${report.report}, ${report.reportId}`,
      Creator: 'gram-panchayat-api',
      CreationDate: report.generatedAt,
    },
  });
  for (const [key, data] of Object.entries(fonts())) doc.registerFont(key, data);
  const w = new Writer(doc);
  const chunks: Buffer[] = [];
  doc.on('data', (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const left = MARGIN;
  const contentWidth = doc.page.width - 2 * MARGIN;
  const bottom = () => doc.page.height - MARGIN - FOOTER_SPACE;
  let y = MARGIN;

  const newPage = () => {
    doc.addPage();
    y = MARGIN;
    w.line(
      `${report.title.en} / ${report.title.gu}`,
      left,
      y,
      contentWidth,
      { size: 8, color: COLOR.muted },
      'left',
    );
    y += 16;
  };

  // ----- title and report details -----
  doc.rect(left, y, contentWidth, 3).fill(COLOR.accent);
  y += 10;
  y += w.paragraph(report.title.en, left, y, contentWidth, { size: 15, bold: true, color: COLOR.accent });
  y += w.paragraph(report.title.gu, left, y, contentWidth, { size: 12.5, bold: true, color: COLOR.accent });
  y += 6;
  const labelWidth = Math.min(230, contentWidth * 0.36);
  for (const item of report.info) {
    const label = `${item.label.en} / ${item.label.gu}`;
    const h = Math.max(
      w.wrap(label, labelWidth - 6, { size: 8 }).length,
      w.wrap(item.value, contentWidth - labelWidth, { size: 8 }).length,
    );
    w.paragraph(label, left, y, labelWidth - 6, { size: 8, color: COLOR.muted });
    w.paragraph(item.value, left + labelWidth, y, contentWidth - labelWidth, { size: 8, bold: true });
    y += h * w.lineHeight(8) + 1;
  }
  y += 6;

  // ----- tables -----
  const drawHeader = (section: ReportSection, l: Layout) => {
    const style = { size: l.size - 0.5, bold: true };
    const cells = section.columns.map((c, i) => {
      const inner = l.widths[i] - 2 * PAD_X;
      return [...w.wrap(c.header.en, inner, style), ...w.wrap(c.header.gu, inner, style)];
    });
    const h = Math.max(...cells.map((c) => c.length)) * w.lineHeight(style.size) + 2 * PAD_Y;
    doc.rect(l.x, y, l.width, h).fill(COLOR.headerFill);
    let x = l.x;
    section.columns.forEach((c, i) => {
      cells[i].forEach((text, n) =>
        w.line(
          text,
          x + PAD_X,
          y + PAD_Y + n * w.lineHeight(style.size),
          l.widths[i] - 2 * PAD_X,
          style,
          isNumeric(c) ? 'right' : 'left',
        ),
      );
      x += l.widths[i];
    });
    y += h;
    doc
      .moveTo(l.x, y)
      .lineTo(l.x + l.width, y)
      .lineWidth(0.6)
      .strokeColor(COLOR.accent)
      .stroke();
  };

  const drawRow = (
    section: ReportSection,
    l: Layout,
    values: Record<string, unknown>,
    kind: 'row' | 'total',
    zebra: boolean,
  ) => {
    const style = { size: l.size, bold: kind === 'total' };
    const cells = section.columns.map((c, i) =>
      w.wrap(cellText(values[c.key], c, kind === 'total'), l.widths[i] - 2 * PAD_X, style),
    );
    const h = Math.max(...cells.map((c) => c.length)) * w.lineHeight(l.size) + 2 * PAD_Y;
    if (y + h > bottom()) {
      newPage();
      drawHeader(section, l);
    }
    if (kind === 'total') {
      doc.rect(l.x, y, l.width, h).fill(COLOR.totalFill);
      doc
        .moveTo(l.x, y)
        .lineTo(l.x + l.width, y)
        .lineWidth(0.8)
        .strokeColor(COLOR.accent)
        .stroke();
    } else if (zebra) {
      doc.rect(l.x, y, l.width, h).fill(COLOR.zebra);
    }
    let x = l.x;
    section.columns.forEach((c, i) => {
      cells[i].forEach((text, n) =>
        w.line(
          text,
          x + PAD_X,
          y + PAD_Y + n * w.lineHeight(l.size),
          l.widths[i] - 2 * PAD_X,
          style,
          isNumeric(c) ? 'right' : 'left',
        ),
      );
      x += l.widths[i];
    });
    y += h;
    doc
      .moveTo(l.x, y)
      .lineTo(l.x + l.width, y)
      .lineWidth(0.3)
      .strokeColor(COLOR.rule)
      .stroke();
  };

  const sectionTitle = (title: Bilingual) => {
    if (y + 60 > bottom()) newPage();
    y += w.paragraph(`${title.en} / ${title.gu}`, left, y, contentWidth, {
      size: 10,
      bold: true,
      color: COLOR.accent,
    });
    y += 3;
  };

  const cellText = (raw: unknown, c: ReportColumn, total: boolean): string =>
    total && raw === TOTAL[report.lang]
      ? `${TOTAL.en} / ${TOTAL.gu}`
      : total && (raw === null || raw === undefined)
        ? ''
        : pdfValue(raw as never, c.kind, report.lang);

  for (const full of report.sections) {
    const section: ReportSection = { ...full, columns: full.columns.filter((c) => !c.csvOnly) };
    sectionTitle(section.title);
    const size = section.columns.length > 12 ? BODY - 0.5 : BODY;
    const all = [...section.rows, ...(section.totals ? [section.totals] : [])];
    const longestWord = (texts: string[], style: { size: number; bold?: boolean }) =>
      Math.max(0, ...texts.flatMap((t) => t.split(/\s+/)).map((word) => w.width(word, style)));
    const mins = section.columns.map((c) => {
      const values = isAtomic(c)
        ? all.map((r) =>
            w.width(cellText(r[c.key], c, r === section.totals), { size, bold: r === section.totals }),
          )
        : [
            Math.min(
              MAX_WORD_WIDTH,
              longestWord(
                all.slice(0, WORD_SAMPLE_ROWS).map((r) => cellText(r[c.key], c, r === section.totals)),
                { size },
              ),
            ),
          ];
      const header = Math.min(
        MAX_WORD_WIDTH,
        longestWord([c.header.en, c.header.gu], { size: size - 0.5, bold: true }),
      );
      return Math.max(header, ...values) + 2 * PAD_X + 1;
    });
    const tableWidth = section.columns.length <= 3 ? Math.min(contentWidth, 400) : contentWidth;
    const l: Layout = {
      x: left,
      size,
      width: tableWidth,
      widths: columnWidths(
        section.columns.map((c) => c.width ?? 1),
        mins,
        tableWidth,
      ),
    };
    drawHeader(section, l);
    if (section.rows.length === 0) {
      drawRow(
        section,
        l,
        { [section.columns[0].key]: 'No records for this selection / આ પસંદગી માટે કોઈ નોંધ નથી' },
        'row',
        false,
      );
    }
    section.rows.forEach((r, i) => drawRow(section, l, r, 'row', i % 2 === 1));
    if (section.totals) drawRow(section, l, section.totals, 'total', false);
    y += 12;
  }

  // ----- notes -----
  if (report.notes.length > 0) {
    sectionTitle({ en: 'Notes', gu: 'નોંધ' });
    for (const n of report.notes) {
      const height =
        (w.wrap(n.en, contentWidth - 10, { size: 7.5 }).length +
          w.wrap(n.gu, contentWidth - 10, { size: 7.5 }).length) *
          w.lineHeight(7.5) +
        4;
      if (y + height > bottom()) newPage();
      w.line('•', left, y, 8, { size: 7.5, color: COLOR.muted }, 'left');
      y += w.paragraph(n.en, left + 10, y, contentWidth - 10, { size: 7.5, color: COLOR.muted });
      y += w.paragraph(n.gu, left + 10, y, contentWidth - 10, { size: 7.5, color: COLOR.muted });
      y += 4;
    }
  }

  // ----- footers -----
  const range = doc.bufferedPageRange();
  const coverage: Bilingual =
    report.audience === 'PUBLIC'
      ? { en: 'Published records only', gu: 'માત્ર પ્રકાશિત નોંધો' }
      : { en: 'Internal — confidential', gu: 'આંતરિક — ગોપનીય' };
  const generated = report.info.find((i) => i.label.en === 'Generated on')?.value ?? '';
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    const fy = doc.page.height - MARGIN - 14;
    doc
      .moveTo(left, fy - 4)
      .lineTo(left + contentWidth, fy - 4)
      .lineWidth(0.4)
      .strokeColor(COLOR.rule)
      .stroke();
    const style = { size: 7, color: COLOR.muted };
    // Keep footer text inside the bottom margin without triggering pdfkit's automatic page break.
    const savedBottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    w.line(
      `${coverage.en} / ${coverage.gu} · ${generated} · ${report.reportId}`,
      left,
      fy,
      contentWidth * 0.75,
      style,
      'left',
    );
    w.line(
      `Page ${i + 1} of ${range.count} / પાનું ${i + 1} / ${range.count}`,
      left,
      fy,
      contentWidth,
      style,
      'right',
    );
    doc.page.margins.bottom = savedBottom;
  }
  doc.end();
  return done;
}
