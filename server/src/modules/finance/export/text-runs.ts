/**
 * Gujarati text needs the Gujarati font (shaped by fontkit: conjuncts, reph, vowel-sign reordering); that font has no
 * Latin letters or digits, so mixed text is split into script runs, each drawn with the matching font. Spaces and
 * joiners stay with the run they are in, so a Gujarati word is never cut apart.
 */
export interface TextRun {
  text: string;
  gujarati: boolean;
}

export function isGujaratiCodePoint(cp: number): boolean {
  return (cp >= 0x0a80 && cp <= 0x0aff) || cp === 0x0964 || cp === 0x0965;
}

/** Characters both fonts have that should not start a new run. */
function isNeutral(cp: number): boolean {
  return cp === 0x20 || cp === 0xa0 || cp === 0x200c || cp === 0x200d;
}

export function scriptRuns(text: string): TextRun[] {
  const runs: TextRun[] = [];
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    const last = runs[runs.length - 1];
    const gujarati = isNeutral(cp) && last ? last.gujarati : isGujaratiCodePoint(cp);
    if (last && last.gujarati === gujarati) last.text += ch;
    else runs.push({ text: ch, gujarati });
  }
  return runs;
}

/** User-perceived characters (keeps Gujarati clusters whole when a long word must be broken). */
export function graphemes(text: string): string[] {
  return [...new Intl.Segmenter('gu', { granularity: 'grapheme' }).segment(text)].map((s) => s.segment);
}
