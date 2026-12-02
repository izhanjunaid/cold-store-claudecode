import { describe, it, expect } from 'vitest';
import { parseCsv } from './csv';

describe('parseCsv', () => {
  it('reads rows keyed by a normalised header', () => {
    expect(parseCsv('Receipt No,Owner,Quantity\nOLD-1,Haji Bashir,10\n')).toEqual([{ receipt_no: 'OLD-1', owner: 'Haji Bashir', quantity: '10' }]);
  });

  it('handles quotes, commas and doubled quotes inside a field, CRLF and a byte-order mark', () => {
    const rows = parseCsv('﻿name,note\r\n"Rana, Traders","said ""ok"""\r\n');
    expect(rows).toEqual([{ name: 'Rana, Traders', note: 'said "ok"' }]);
  });

  it('keeps a line break inside quotes, skips blank lines, and fills a short row with blanks', () => {
    expect(parseCsv('a,b\n"x\ny",1\n\n2\n')).toEqual([
      { a: 'x\ny', b: '1' },
      { a: '2', b: '' },
    ]);
  });

  it('a file with only a header, or nothing, gives no rows', () => {
    expect(parseCsv('a,b\n')).toEqual([]);
    expect(parseCsv('')).toEqual([]);
  });
});
