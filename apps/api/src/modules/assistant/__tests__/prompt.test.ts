import { describe, it, expect, beforeAll } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadGuide, type Guide } from '../guide';
import { buildMessages, readGuideTool, RULES } from '../prompt';

let guide: Guide;

beforeAll(() => {
  const dir = mkdtempSync(join(tmpdir(), 'prompt-guide-'));
  writeFileSync(join(dir, '00-overview.md'), '---\nid: overview\ntitle: Overview title\nroutes: []\nkeywords: []\n---\nOverview body.\n');
  writeFileSync(
    join(dir, '10-dispatch.md'),
    '---\nid: dispatch-desk\ntitle: Dispatch Desk title\nroutes: [/dispatch/*]\nkeywords: []\n---\nDispatch body.\n',
  );
  writeFileSync(join(dir, '20-gate.md'), '---\nid: gate\ntitle: Gate title\nroutes: [/gate/*]\nkeywords: []\n---\nGate body.\n');
  guide = loadGuide(dir);
});

const base = () => ({
  guide,
  path: '/dispatch',
  role: 'OPERATOR',
  permissionLabels: ['Book withdrawals', 'Use Help'],
  screens: [
    { label: 'Dispatch Desk', href: '/dispatch' },
    { label: 'Lots', href: '/lots' },
  ],
  storeWords: { Room: 'Kamra' },
  today: '2026-12-17',
  pageTitle: 'Dispatch Desk',
  errorCode: 'LOT_BALANCE_INSUFFICIENT',
  errorMessage: 'Cannot withdraw [num 1] bags.',
  history: [
    { role: 'user' as const, text: 'pehla sawal' },
    { role: 'assistant' as const, text: 'pehla jawab' },
    { role: 'user' as const, text: 'doosra sawal' },
  ],
});

describe('buildMessages', () => {
  it('puts the rules, the role, today and the page in the system message', () => {
    const [system] = buildMessages(base());
    expect(system!.role).toBe('system');
    expect(system!.content).toContain(RULES);
    expect(system!.content).toContain('OPERATOR');
    expect(system!.content).toContain('2026-12-17');
    expect(system!.content).toContain('Book withdrawals');
    expect(system!.content).toContain('LOT_BALANCE_INSUFFICIENT');
    expect(system!.content).toContain('Cannot withdraw [num 1] bags.');
    expect(system!.content).toContain('"Room" is called "Kamra"');
  });

  it('includes the guide sections for this page and the table of contents, not other sections in full', () => {
    const content = buildMessages(base())[0]!.content!;
    expect(content).toContain('Dispatch Desk title');
    expect(content).toContain('Dispatch body.');
    expect(content).toContain('Overview body.');
    expect(content).toContain('gate: Gate title'); // in the table of contents
    expect(content).not.toContain('Gate body.');
  });

  it('lists exactly the screens the request sent', () => {
    const content = buildMessages({ ...base(), screens: [{ label: 'Gate Pass', href: '/gate' }] })[0]!.content!;
    const block = content.split('Screens this person can open:\n')[1]!.split('\n\n')[0]!;
    expect(block).toBe('- Gate Pass (/gate)');
  });

  it('follows with the conversation in order', () => {
    const msgs = buildMessages(base());
    expect(msgs.slice(1)).toEqual([
      { role: 'user', content: 'pehla sawal' },
      { role: 'assistant', content: 'pehla jawab' },
      { role: 'user', content: 'doosra sawal' },
    ]);
  });

  it('says so when there is no error on the page', () => {
    const content = buildMessages({ ...base(), errorCode: undefined, errorMessage: undefined })[0]!.content!;
    expect(content).toContain('No error was shown to them in the last ten minutes.');
  });
});

describe('readGuideTool', () => {
  it('offers exactly the guide section ids', () => {
    const tool = readGuideTool(guide);
    expect(tool.function.name).toBe('read_guide');
    expect((tool.function.parameters as { properties: { section_id: { enum: string[] } } }).properties.section_id.enum).toEqual([
      'overview',
      'dispatch-desk',
      'gate',
    ]);
  });
});
