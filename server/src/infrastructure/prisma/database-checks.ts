/** A Gujarati sample used to verify that text survives the database round trip unchanged. */
export const GUJARATI_PROBE = 'ગ્રામ પંચાયત';

export interface UnicodeProbeResult {
  /** pg_encoding_to_char of the current database, e.g. "UTF8". */
  encoding: string;
  /** The probe text as returned by the database. */
  echoed: string;
  /** similarity(probe, probe) from pg_trgm, or null when the extension is not installed yet. */
  trigramSimilarity: number | null;
}

/**
 * Returns the problems that make the database unfit for Gujarati content (empty when fine).
 * - The encoding must be UTF8, otherwise Gujarati cannot be stored at all.
 * - The text must come back byte-identical.
 * - Under a non-UTF-8 locale (e.g. plain "C") pg_trgm sees no characters in Gujarati and
 *   similarity is 0, which silently breaks search.
 */
export function unicodeSupportProblems(result: UnicodeProbeResult): string[] {
  const problems: string[] = [];
  if (result.encoding !== 'UTF8') {
    problems.push(`database encoding is ${result.encoding}, expected UTF8`);
  }
  if (result.echoed !== GUJARATI_PROBE) {
    problems.push('Gujarati text does not survive a database round trip unchanged');
  }
  if (result.trigramSimilarity !== null && result.trigramSimilarity < 0.99) {
    problems.push(
      `Gujarati trigram search does not work (similarity ${result.trigramSimilarity}); ` +
        'create the database with a UTF-8 locale such as C.UTF-8',
    );
  }
  return problems;
}
