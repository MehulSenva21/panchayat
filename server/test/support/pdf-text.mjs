// Prints the text of a PDF as JSON ({ pages, lines, actualText, fonts, info }) using pdfjs-dist (Mozilla's PDF
// reader). Run as a separate process by the e2e tests: `node test/support/pdf-text.mjs <file.pdf>`.
// lines: text items sharing a baseline, left to right (glyph order: Gujarati comes out in visual order).
// actualText: the /ActualText of every marked-content span (the logical Gujarati text viewers copy and search).
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

const data = new Uint8Array(readFileSync(process.argv[2]));
const pdf = await getDocument({ data, useSystemFonts: false, disableFontFace: true, verbosity: 0 }).promise;
const lines = [];
for (let n = 1; n <= pdf.numPages; n++) {
  const page = await pdf.getPage(n);
  const content = await page.getTextContent();
  const rows = new Map();
  for (const item of content.items) {
    if (!('str' in item) || item.str === '') continue;
    const y = Math.round(item.transform[5] * 2) / 2;
    const key = [...rows.keys()].find((k) => Math.abs(k - y) <= 1.5) ?? y;
    if (!rows.has(key)) rows.set(key, []);
    rows.get(key).push({ x: item.transform[4], s: item.str, w: item.width });
  }
  for (const y of [...rows.keys()].sort((a, b) => b - a)) {
    const items = rows.get(y).sort((a, b) => a.x - b.x);
    let text = '';
    let end = null;
    for (const it of items) {
      if (end !== null && it.x - end > 1.2) text += ' | ';
      text += it.s;
      end = it.x + it.w;
    }
    lines.push({ page: n, text });
  }
}
const meta = await pdf.getMetadata();

/** Literal PDF string starting after "(" at i: returns [bytes, next index]. */
function literal(src, i) {
  const out = [];
  let depth = 1;
  while (i < src.length) {
    let c = src[i++];
    if (c === 0x5c) {
      const e = src[i++];
      const map = { 0x6e: 10, 0x72: 13, 0x74: 9, 0x62: 8, 0x66: 12 };
      if (map[e] !== undefined) out.push(map[e]);
      else if (e >= 0x30 && e <= 0x37) {
        let oct = String.fromCharCode(e);
        while (oct.length < 3 && src[i] >= 0x30 && src[i] <= 0x37) oct += String.fromCharCode(src[i++]);
        out.push(parseInt(oct, 8));
      } else if (e !== 0x0a && e !== 0x0d) out.push(e);
      continue;
    }
    if (c === 0x28) depth++;
    if (c === 0x29 && --depth === 0) break;
    out.push(c);
  }
  return [Buffer.from(out), i];
}
function decodeText(bytes) {
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return bytes.subarray(2).swap16().toString('utf16le');
  return bytes.toString('latin1');
}
const raw = readFileSync(process.argv[2]); // pdfjs detaches `data`
const actualText = [];
const fonts = new Set();
for (const m of raw.toString('latin1').matchAll(/\/BaseFont\s*\/([A-Za-z0-9+_-]+)/g))
  fonts.add(m[1].replace(/^[A-Z]{6}\+/, ''));
let at = 0;
while ((at = raw.indexOf('stream', at)) !== -1) {
  let start = at + 6;
  if (raw[start] === 0x0d) start++;
  if (raw[start] === 0x0a) start++;
  const end = raw.indexOf('endstream', start);
  if (end === -1) break;
  at = end + 9;
  let body;
  try {
    body = inflateSync(raw.subarray(start, end));
  } catch {
    continue;
  }
  const text = body.toString('latin1');
  let i = 0;
  while ((i = text.indexOf('/ActualText (', i)) !== -1) {
    const [bytes, next] = literal(body, i + 13);
    actualText.push(decodeText(Buffer.from(bytes)));
    i = next;
  }
}
process.stdout.write(
  JSON.stringify({ pages: pdf.numPages, lines, actualText, fonts: [...fonts], info: meta.info }),
);
