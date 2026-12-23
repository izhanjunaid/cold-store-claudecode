import { describe, it, expect } from 'vitest';
import { createScrubber } from '../scrub';

describe('createScrubber: names the store holds', () => {
  it('replaces a party name', () => {
    expect(createScrubber(['Aslam']).scrub('Aslam ka bill')).toBe('[name 1] ka bill');
  });

  it('replaces an Urdu-script name', () => {
    expect(createScrubber(['اسلم']).scrub('اسلم کا بل')).toBe('[name 1] کا بل');
  });

  it('prefers the longest name and numbers each distinct name', () => {
    expect(createScrubber(['Aslam', 'Muhammad Aslam']).scrub('Muhammad Aslam aur Aslam')).toBe('[name 1] aur [name 2]');
  });

  it('gives the same name the same placeholder, whatever its case', () => {
    expect(createScrubber(['Aslam']).scrub('Aslam, ASLAM, aslam')).toBe('[name 1], [name 1], [name 1]');
  });

  it('leaves a name inside another word alone', () => {
    expect(createScrubber(['Ali']).scrub('Alishan Traders')).toBe('Alishan Traders');
  });

  it('replaces a three-letter name standing alone', () => {
    expect(createScrubber(['Ali']).scrub('Ali ka hisaab')).toBe('[name 1] ka hisaab');
  });

  it.each([
    ['a first name alone', 'Aslam ka udhaar'],
    ['two of its words', 'Haji Aslam ka bill'],
    ['its middle and last words', 'Muhammad Aslam ka lot'],
    ['any case', 'ASLAM ka hisab'],
  ])('removes part of a longer name: %s', (_label, text) => {
    expect(createScrubber(['Haji Muhammad Aslam & Sons']).scrub(text)).not.toMatch(/aslam|haji|muhammad/i);
  });

  it('removes part of an Urdu name, short words included', () => {
    const s = createScrubber(['ملک حسن علی']);
    expect(s.scrub('حسن کا حساب')).toBe('[name 1] کا حساب');
    expect(s.scrub('علی کا بل')).toBe('[name 2] کا بل');
  });

  it('keeps everyday words that are also part of a name', () => {
    const s = createScrubber(['Siraj Din & Sons', 'Rehman Cold Store', 'New Potato Traders'], new Set(['cold', 'store', 'potato']));
    expect(s.scrub('kitne din ka kiraya, cold store mein potato')).toBe('kitne din ka kiraya, cold store mein potato');
    expect(createScrubber(['Punjab Enterprises']).scrub('Punjab ka sales tax')).toBe('Punjab ka sales tax');
    expect(s.scrub('Siraj ka bill')).toBe('[name 1] ka bill');
    expect(s.scrub('Rehman Cold Store ka bill')).toBe('[name 2] ka bill'); // the whole name still goes
  });

  it('a login named after its job does not blank out that word', () => {
    expect(createScrubber(['Gate', 'Manager'], new Set(['gate', 'manager'])).scrub('gate pass, manager ko')).toBe('gate pass, manager ko');
  });

  it('matches a name typed on an Arabic keyboard, or with its vowel marks', () => {
    const s = createScrubber(['علی اکبر', 'ملک ریاض']);
    expect(s.scrub('علي اكبر کا بل')).toBe('[name 1] کا بل');
    expect(s.scrub('مَلِک رِیاض کا بل')).toBe('[name 2] کا بل');
    expect(s.restore('[name 1]')).toBe('علي اكبر'); // as the person typed it
  });

  it('removes a marka of letters and digits whole', () => {
    expect(createScrubber(['ZK-786']).scrub('marka ZK-786 kahan')).toBe('marka [name 1] kahan');
  });

  it('ignores names shorter than three letters', () => {
    expect(createScrubber(['AK']).scrub('AK marka')).toBe('AK marka');
  });

  it('escapes names with regex characters and does not throw', () => {
    const s = createScrubber(['A.K. Traders (Pvt)', 'M/s Ali+Sons']);
    expect(s.scrub('A.K. Traders (Pvt) and M/s Ali+Sons')).toBe('[name 1] and [name 2]');
    expect(s.scrub('AxK. Traders')).toBe('AxK. Traders'); // the dot is literal
  });

  it('matches a name whatever the spacing between its words', () => {
    expect(createScrubber(['Zubair Khan']).scrub('Zubair   Khan ka')).toBe('[name 1] ka');
  });
});

describe('createScrubber: numbers', () => {
  it('replaces amounts with Pakistani grouping and Urdu digits as one number each', () => {
    expect(createScrubber([]).scrub('Rs 1,50,000 aur ۱۵۰۰۰')).toBe('Rs [num 1] aur [num 2]');
  });

  it('leaves no digit of a phone number', () => {
    expect(createScrubber([]).scrub('0300-1234567')).not.toMatch(/\p{Nd}{2,}/u);
  });

  it('leaves no long digit run of a CNIC', () => {
    expect(createScrubber([]).scrub('35202-1234567-1')).not.toMatch(/\p{Nd}{2,}/u);
  });

  it('keeps the letters of a plate, not its number', () => {
    expect(createScrubber([]).scrub('LEA-1234')).toBe('LEA-[num 1]');
  });

  it.each([
    ['5 lakh', '[num 1] lakh'],
    ['1.5 lakh ka udhaar', '[num 1] lakh ka udhaar'],
    ['50 bags', '[num 1] bags'],
    ['۵ لاکھ', '[num 1] لاکھ'],
    ['LEA-12', 'LEA-[num 1]'],
    ['Lot balance is 45 bags.', 'Lot balance is [num 1] bags.'],
  ])('removes short numbers too: %s', (text, out) => {
    expect(createScrubber([]).scrub(text)).toBe(out);
  });

  it("keeps the step numbers of a list, so Help's earlier answers stay readable", () => {
    const text = '1. Open Lots.\n2. Press Add 40 bags.\n  10) Save.';
    expect(createScrubber([]).scrub(text)).toBe('1. Open Lots.\n2. Press Add [num 1] bags.\n  10) Save.');
  });

  it('a number after a name is not taken for a step number', () => {
    expect(createScrubber(['Aslam']).scrub('Aslam 5. kal')).toBe('[name 1] [num 1]. kal');
  });

  it('replaces a lot number', () => {
    expect(createScrubber([]).scrub('lot L-2026-0042 kahan hai')).toBe('lot L-[num 1]-[num 2] kahan hai');
  });
});

describe('restore', () => {
  it('swaps placeholders back, tolerating case and spacing, and leaves unknown ones', () => {
    const s = createScrubber(['Aslam']);
    s.scrub('Aslam owes');
    expect(s.restore('[name 1] owes, see [Name 1], [name1], [ name 1 ], [name 9]')).toBe(
      'Aslam owes, see Aslam, Aslam, Aslam, [name 9]',
    );
  });

  it('understands a placeholder written with Urdu digits or an underscore', () => {
    const s = createScrubber(['Aslam']);
    s.scrub('Aslam');
    expect(s.restore('[name ۱] aur [name_1]')).toBe('Aslam aur Aslam');
  });

  it('swaps numbers back too', () => {
    const s = createScrubber([]);
    expect(s.scrub('1,50,000 kyun')).toBe('[num 1] kyun');
    expect(s.restore('[num 1] is on the bill')).toBe('1,50,000 is on the bill');
  });
});

describe('scrubPath', () => {
  it('turns ids into :id and scrubs the rest', () => {
    const s = createScrubber([]);
    expect(s.scrubPath('/lots/3f2a9c1e-1b2c-4d5e-8f90-1234567890ab')).toBe('/lots/:id');
    expect(s.scrubPath('/reports/party-statement/3f2a9c1e-1b2c-4d5e-8f90-1234567890ab?from=2026-07-01')).toBe(
      '/reports/party-statement/:id?from=[num 1]-[num 2]-[num 3]',
    );
  });
});

describe('scale', () => {
  it('handles 5,000 names quickly', () => {
    const names = Array.from({ length: 5000 }, (_, i) => `Party Name ${i} Traders`);
    const text = 'Party Name 4999 Traders ka bill kyun aaya? '.repeat(25);
    const t0 = performance.now();
    const s = createScrubber(names);
    const t1 = performance.now();
    const out = s.scrub(text);
    const t2 = performance.now();
    expect(out).not.toContain('Party Name 4999');
    expect(t1 - t0).toBeLessThan(500);
    expect(t2 - t1).toBeLessThan(50);
  });
});
