import * as fontkit from 'fontkit';
import { join } from 'node:path';
import { FinanceVerificationPolicy } from '../verification-policy';
import { csvField, renderCsv, UTF8_BOM } from './csv-renderer';
import { csvValue, dmy, groupInr, indiaDateTime, monthName, pdfValue } from './format';
import { columnWidths, renderPdf } from './pdf-renderer';
import { buildCategories, buildSeries } from './report-builders';
import { NOTES, type ReportDocument, TITLES } from './report-model';
import { graphemes, scriptRuns } from './text-runs';

const FONTS = join(__dirname, '..', '..', '..', 'assets', 'fonts');

function sampleDoc(overrides: Partial<ReportDocument> = {}): ReportDocument {
  const built = buildCategories(
    {
      categories: [
        {
          categoryId: 'c1',
          code: 'ROAD',
          label: 'રસ્તાનું બાંધકામ',
          amount: '845000.00',
          count: 2,
          reversalCount: 0,
          sharePercent: '55.3',
          share: {} as never,
          sortOrder: 1,
        },
        {
          categoryId: 'c2',
          code: 'OTHER',
          label: '=HYPERLINK("http://x")',
          amount: '-118.00',
          count: 1,
          reversalCount: 1,
          sharePercent: null,
          share: {} as never,
          sortOrder: 2,
        },
      ],
      total: '844882.00',
    },
    'gu',
  );
  return {
    report: 'expense-categories',
    title: TITLES['expense-categories'],
    audience: 'PUBLIC',
    lang: 'gu',
    info: [{ label: { en: 'Gram Panchayat', gu: 'ગ્રામ પંચાયત' }, value: 'મોટા પોંઢા, "North"' }],
    sections: built.sections,
    notes: [NOTES.publishedOnly, ...built.notes],
    reportId: '00000000-0000-4000-8000-000000000001',
    generatedAt: new Date('2026-12-07T11:50:00Z'),
    fileName: 'sample',
    ...overrides,
  };
}

describe('finance exports: formatting', () => {
  it('formats INR with Indian grouping, dates as DD-MM-YYYY and months by name', () => {
    expect(groupInr('1528550.00')).toBe('15,28,550.00');
    expect(groupInr('-48000.00')).toBe('-48,000.00');
    expect(groupInr('999.5')).toBe('999.50');
    expect(dmy('2026-05-31')).toBe('31-05-2026');
    expect(monthName('2026-05', 'en')).toBe('May 2026');
    expect(monthName('2027-01', 'gu')).toBe('જાન્યુઆરી 2027');
    expect(indiaDateTime(new Date('2026-12-07T11:50:00Z'), 'dmy')).toBe('07-12-2026 17:20 IST');
  });

  it('CSV values are machine-friendly by default; PDF values are for reading', () => {
    expect(csvValue('1528550.00', 'money', 'plain')).toBe('1528550.00');
    expect(csvValue('1528550.00', 'money', 'inr')).toBe('₹15,28,550.00');
    expect(csvValue(null, 'percent', 'plain')).toBe('');
    expect(pdfValue('33.9', 'percent', 'en')).toBe('33.9%');
    expect(pdfValue(null, 'money', 'en')).toBe('—');
    expect(pdfValue('2026-06-10', 'date', 'gu')).toBe('10-06-2026');
  });
});

describe('finance exports: CSV', () => {
  it('starts with a UTF-8 BOM, uses CRLF and keeps Gujarati intact', () => {
    const csv = renderCsv(sampleDoc());
    expect(csv.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
    const text = csv.toString('utf8');
    expect(text.startsWith(UTF8_BOM)).toBe(true);
    expect(text).toContain('\r\n');
    expect(text).toContain('રસ્તાનું બાંધકામ');
    expect(text).toContain('Expense-category report / ખર્ચના પ્રકાર મુજબ અહેવાલ');
  });

  it('quotes fields per RFC 4180 and neutralises spreadsheet formulas in text cells only', () => {
    expect(csvField('a,b')).toBe('"a,b"');
    expect(csvField('say "hi"')).toBe('"say ""hi"""');
    const text = renderCsv(sampleDoc()).toString('utf8');
    expect(text).toContain(`"'=HYPERLINK(""http://x"")"`);
    expect(text).toContain('"મોટા પોંઢા, ""North"""');
    expect(text).toContain(',-118.00,'); // a negative amount is a number, not a formula
    expect(text).toContain('Total / કુલ,,844882.00');
  });
});

describe('finance exports: Gujarati PDF text', () => {
  it('splits text into Gujarati and Latin runs; spaces stay inside a run', () => {
    expect(scriptRuns('Receipts (₹) / આવક (₹)')).toEqual([
      { text: 'Receipts (₹) / ', gujarati: false },
      { text: 'આવક ', gujarati: true },
      { text: '(₹)', gujarati: false },
    ]);
    expect(graphemes('ક્ષતિ').length).toBeLessThan([...'ક્ષતિ'].length);
  });

  it('the embedded Gujarati font shapes conjuncts, reph and the i-sign (fontkit)', () => {
    const font = fontkit.openSync(join(FONTS, 'NotoSansGujarati-Regular.ttf')) as fontkit.Font;
    const kssa = font.layout('ક્ષ');
    expect(kssa.glyphs).toHaveLength(1); // ka + virama + ssa -> one conjunct glyph
    const kharch = font.layout('ખર્ચ').glyphs.map((g) => g.name);
    expect(kharch[kharch.length - 1]).toMatch(/reph/); // ra + virama -> reph drawn after cha
    const kimmat = font.layout('કિંમત').glyphs.map((g) => g.name);
    expect(kimmat[0]).toMatch(/^ivowelsign/); // i-sign drawn before ka
    expect(font.hasGlyphForCodePoint('₹'.codePointAt(0)!)).toBe(true);
  });

  it('renders an A4 PDF embedding Noto Sans and Noto Sans Gujarati, with ActualText for Gujarati runs', async () => {
    const pdf = await renderPdf(sampleDoc());
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    const raw = pdf.toString('latin1');
    expect(raw).toMatch(/\/BaseFont \/[A-Z]{6}\+NotoSansGujarati-Regular/);
    expect(raw).toMatch(/\/BaseFont \/[A-Z]{6}\+NotoSans-Regular/);
    expect(raw).toContain('/MediaBox [0 0 595.28 841.89]');
  });

  it('uses landscape for wide tables', async () => {
    const built = buildSeries(
      {
        items: [
          { date: '2026-04-01', openingBalance: '0.00', income: '1.00', expenses: '0.00', net: '1.00' },
        ],
        totals: {
          openingBalance: '0.00',
          income: '1.00',
          expenses: '0.00',
          net: '1.00',
          closingBalance: '1.00',
        },
      } as never,
      'date',
      true,
      'en',
    );
    const pdf = await renderPdf(sampleDoc({ report: 'daily', sections: built.sections, lang: 'en' }));
    expect(pdf.toString('latin1')).toContain('/MediaBox [0 0 841.89 595.28]');
  });
});

describe('finance exports: PDF column widths', () => {
  it('shares the width by weight, keeps every minimum, and scales minimums down only when they cannot fit', () => {
    expect(columnWidths([1, 1], [0, 0], 100)).toEqual([50, 50]);
    expect(columnWidths([1, 3], [40, 0], 100)).toEqual([40, 60]); // weight gives 25 < 40
    const w = columnWidths([1, 1, 1], [10, 50, 10], 120);
    expect(w[1]).toBe(50);
    expect(w[0] + w[2]).toBeCloseTo(70);
    expect(columnWidths([1, 1], [100, 100], 100)).toEqual([50, 50]);
  });
});

describe('finance verification policy', () => {
  it('Release 1: verification is optional everywhere', async () => {
    await expect(new FinanceVerificationPolicy().requiresVerification({ stateId: 'gj' })).resolves.toBe(
      false,
    );
  });
});
