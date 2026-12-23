import { describe, it, expect, beforeAll } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadGuide, type Guide } from '../guide';

const section = (front: string, body: string) => `---\n${front}\n---\n${body}\n`;

let dir: string;
let guide: Guide;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'guide-'));
  writeFileSync(
    join(dir, '00-overview.md'),
    section('id: overview\ntitle: What ColdChain is\nroutes: []\nkeywords: [help, madad, مدد]', 'Overview body.'),
  );
  writeFileSync(
    join(dir, '10-dispatch.md'),
    section(
      'id: dispatch-desk\ntitle: Dispatch Desk (withdrawals and trucks)\nroutes: [/dispatch, /dispatch/*]\nkeywords: [nikasi, withdrawal, نکاسی]',
      'Dispatch body.',
    ),
  );
  writeFileSync(
    join(dir, '20-lots.md'),
    section('id: lots\ntitle: Lots\nroutes: [/lots, /lots/:id, /lots/new]\nkeywords: [lot]', 'Lots body.'),
  );
  guide = loadGuide(dir);
});

describe('loadGuide', () => {
  it('reads each section with its front matter', () => {
    const d = guide.byId('dispatch-desk')!;
    expect(d.title).toBe('Dispatch Desk (withdrawals and trucks)');
    expect(d.routes).toEqual(['/dispatch', '/dispatch/*']);
    expect(d.keywords).toEqual(['nikasi', 'withdrawal', 'نکاسی']);
    expect(d.body.trim()).toBe('Dispatch body.');
  });

  it('matches a path below a /* route, and always adds the overview', () => {
    expect(guide.forPath('/dispatch/123').map((s) => s.id)).toEqual(['dispatch-desk', 'overview']);
    expect(guide.forPath('/dispatch').map((s) => s.id)).toEqual(['dispatch-desk', 'overview']);
  });

  it('matches :id segments', () => {
    expect(guide.forPath('/lots/:id').map((s) => s.id)).toEqual(['lots', 'overview']);
    expect(guide.forPath('/lots/9f0c').map((s) => s.id)).toEqual(['lots', 'overview']);
  });

  it('ignores the query string', () => {
    expect(guide.forPath('/lots?status=OPEN').map((s) => s.id)).toEqual(['lots', 'overview']);
  });

  it('an unknown page gets only the overview', () => {
    expect(guide.forPath('/unknown').map((s) => s.id)).toEqual(['overview']);
  });

  it('byId of an unknown section is undefined', () => {
    expect(guide.byId('nope')).toBeUndefined();
  });

  it('the table of contents lists every section', () => {
    expect(guide.toc()).toBe(
      'overview: What ColdChain is\ndispatch-desk: Dispatch Desk (withdrawals and trucks)\nlots: Lots',
    );
  });

  it('a file without front matter throws, naming the file', () => {
    const bad = mkdtempSync(join(tmpdir(), 'guide-bad-'));
    writeFileSync(join(bad, 'broken.md'), 'no front matter here');
    expect(() => loadGuide(bad)).toThrow(/broken\.md/);
  });
});

describe('the shipped guide', () => {
  const shipped = loadGuide();

  it('has an overview', () => {
    expect(shipped.byId('overview')).toBeDefined();
  });

  it('every section id is unique and every route starts with /', () => {
    const ids = shipped.sections.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const s of shipped.sections) for (const r of s.routes) expect(r.startsWith('/')).toBe(true);
  });
});

describe('the guide and the scrubber', () => {
  it("uses no common first name, since the guide's own words are never removed from a question", () => {
    const names = (
      'aslam akram ahmed ahmad ali akbar amir anwar arif asif aziz bashir bilal ghulam habib hamid hassan hussain ibrahim imran iqbal ' +
      'jalal javed kamran karim khalid khan latif mahmood malik mehmood muhammad mustafa nadeem naveed nawaz noor rafiq rashid rasool ' +
      'rehman riaz saeed sajid saleem shahid shabbir tariq umar usman yaqoob yousaf yusuf zafar zubair fatima ayesha ' +
      'اسلم اکرم احمد علی اکبر بشیر بلال حسن حسین خان رشید ریاض زبیر شاہد عمر عثمان غلام محمد محمود ملک نور یوسف'
    ).split(' ');
    const words = loadGuide().words;
    expect(words.size).toBeGreaterThan(300);
    expect(names.filter((n) => words.has(n))).toEqual([]);
  });
});
