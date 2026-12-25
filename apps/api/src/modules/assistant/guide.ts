import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { wordsOf } from './scrub';

/**
 * The Help assistant's knowledge of ColdChain (docs/33): hand-written sections in `guide/*.md`, shipped
 * in the image so they describe the version the store runs. Each file starts with front matter:
 *
 *   ---
 *   id: dispatch-desk
 *   title: Dispatch Desk (withdrawals and trucks)
 *   routes: [/dispatch, /dispatch/*]
 *   keywords: [nikasi, withdrawal, نکاسی]
 *   ---
 */
export interface GuideSection {
  id: string;
  title: string;
  routes: string[];
  keywords: string[];
  body: string;
}

export interface Guide {
  sections: GuideSection[];
  byId(id: string): GuideSection | undefined;
  /** The sections for this screen, then the overview. */
  forPath(path: string): GuideSection[];
  /** One line per section: `id: title`. */
  toc(): string;
  /** Every word the guide uses. The scrubber leaves these alone: they are the software's words, not a client's. */
  words: ReadonlySet<string>;
}

const OVERVIEW_ID = 'overview';

function parseList(value: string): string[] {
  const inner = value.trim().replace(/^\[/, '').replace(/\]$/, '').trim();
  return inner ? inner.split(',').map((s) => s.trim()).filter(Boolean) : [];
}

function parseSection(file: string, text: string): GuideSection {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!match) throw new Error(`Guide section ${file} has no front matter`);
  const fields: Record<string, string> = {};
  for (const line of match[1]!.split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i > 0) fields[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  if (!fields['id'] || !fields['title']) throw new Error(`Guide section ${file} needs an id and a title`);
  return {
    id: fields['id'],
    title: fields['title'],
    routes: parseList(fields['routes'] ?? ''),
    keywords: parseList(fields['keywords'] ?? ''),
    body: match[2]!.trim(),
  };
}

function routeMatches(route: string, path: string): boolean {
  if (route.endsWith('/*')) {
    const base = route.slice(0, -2);
    return path === base || path.startsWith(`${base}/`);
  }
  const want = route.split('/');
  const got = path.split('/');
  return want.length === got.length && want.every((seg, i) => seg.startsWith(':') || seg === got[i]);
}

export function loadGuide(dir: string = join(__dirname, 'guide')): Guide {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.md'))
    .sort();
  const sections = files.map((f) => parseSection(f, readFileSync(join(dir, f), 'utf8')));
  const byId = new Map(sections.map((s) => [s.id, s]));

  return {
    sections,
    byId: (id) => byId.get(id),
    forPath: (path) => {
      const clean = path.split(/[?#]/)[0]!.replace(/\/+$/, '') || '/';
      const matched = sections.filter((s) => s.id !== OVERVIEW_ID && s.routes.some((r) => routeMatches(r, clean)));
      const overview = byId.get(OVERVIEW_ID);
      return overview ? [...matched, overview] : matched;
    },
    toc: () => sections.map((s) => `${s.id}: ${s.title}`).join('\n'),
    words: new Set(sections.flatMap((s) => wordsOf([s.title, ...s.keywords, s.body].join(' ')))),
  };
}
