/**
 * Read a CSV file's text into rows keyed by its header (docs/32 Stage 9: importing a store's
 * old records). Handles quoted fields with commas, doubled quotes and line breaks inside, CRLF
 * or LF line ends, a byte-order mark, and blank lines. Headers are lower-cased and their
 * spaces become underscores, so "Receipt No" and "receipt_no" are the same column.
 */
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const s = text.replace(/^﻿/, '');

  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') {
        quoted = false;
      } else {
        field += c;
      }
    } else if (c === '"') {
      quoted = true;
    } else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += c;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  const filled = rows.filter((r) => r.some((v) => v.trim() !== ''));
  if (filled.length === 0) return [];
  const header = filled[0]!.map((h) => h.trim().toLowerCase().replace(/\s+/g, '_'));
  return filled.slice(1).map((r) => Object.fromEntries(header.map((h, i) => [h, (r[i] ?? '').trim()])));
}
