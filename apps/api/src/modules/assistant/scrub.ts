import type { PrismaClient } from '@coldchain/db';

/**
 * The trust boundary of the Help assistant (docs/33). Nothing leaves the box for the relay unless it
 * has gone through `scrub`: names this store holds become `[name N]`, numbers of three or more digits
 * become `[num N]`, and `restore` puts them back into the answer the person reads.
 *
 * What it cannot promise (and the screens say so): a name spelled differently from the records,
 * and an amount written in words ("dedh lakh"), pass through.
 */
export interface Scrubber {
  scrub(text: string): string;
  restore(text: string): string;
  scrubPath(path: string): string;
}

const MIN_NAME_LETTERS = 3;
/** Between two words of one name, at most this many separator characters (spaces, dots, slashes). */
const MAX_GAP = 4;
const WORDS = /[\p{L}\p{M}\p{Nd}]+/gu;
const NUMBERS = /\p{Nd}+(?:[.,\s]\p{Nd}+)*/gu;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const PLACEHOLDER = /\[\s*(name|num)\s*(\d+)\s*\]/gi;

const letterCount = (s: string) => (s.match(/[\p{L}\p{M}]/gu) ?? []).length;
const digitCount = (s: string) => (s.match(/\p{Nd}/gu) ?? []).length;
const normalize = (s: string) => s.trim().replace(/\s+/g, ' ');
const lower = (s: string) => s.toLocaleLowerCase();

/** A word trie of the names: matching walks the text's words once, however many names share a first word. */
interface TrieNode {
  next: Map<string, TrieNode>;
  /** Set where a name ends: the punctuation it ends with, e.g. the ')' of 'A.K. Traders (Pvt)'. */
  tail?: string;
}

function buildTrie(names: string[]): TrieNode {
  const root: TrieNode = { next: new Map() };
  for (const raw of names) {
    const name = normalize(raw);
    if (letterCount(name) < MIN_NAME_LETTERS) continue;
    const words = [...name.matchAll(WORDS)];
    if (!words.length) continue;
    let node = root;
    for (const w of words) {
      const key = lower(w[0]);
      let child = node.next.get(key);
      if (!child) node.next.set(key, (child = { next: new Map() }));
      node = child;
    }
    const last = words[words.length - 1]!;
    const tail = name.slice((last.index ?? 0) + last[0].length);
    if (node.tail === undefined || tail.length > node.tail.length) node.tail = tail;
  }
  return root;
}

export function createScrubber(names: string[]): Scrubber {
  const root = buildTrie(names);

  const byValue = new Map<string, string>(); // kind + lower-cased value → placeholder
  const byPlaceholder = new Map<string, string>(); // "name 1" → original text
  const counters = { name: 0, num: 0 };

  const placeholderFor = (kind: 'name' | 'num', value: string): string => {
    const key = `${kind}:${lower(normalize(value))}`;
    const existing = byValue.get(key);
    if (existing) return existing;
    counters[kind] += 1;
    const label = `${kind} ${counters[kind]}`;
    byValue.set(key, `[${label}]`);
    byPlaceholder.set(label, value);
    return `[${label}]`;
  };

  const scrubNumbers = (gap: string): string =>
    gap.replace(NUMBERS, (m) => (digitCount(m) >= 3 ? placeholderFor('num', m) : m));

  const scrub = (text: string): string => {
    const words = [...text.matchAll(WORDS)];
    let out = '';
    let done = 0; // text before this index is already in `out`
    for (let i = 0; i < words.length; i++) {
      const start = words[i]!.index ?? 0;
      if (start < done) continue;
      // The longest name starting at this word.
      let node: TrieNode | undefined = root;
      let best = -1;
      let bestTail = '';
      for (let j = i; j < words.length && node; j++) {
        if (j > i) {
          const prevEnd = (words[j - 1]!.index ?? 0) + words[j - 1]![0].length;
          if ((words[j]!.index ?? 0) - prevEnd > MAX_GAP) break;
        }
        node = node.next.get(lower(words[j]![0]));
        if (node?.tail !== undefined) {
          best = j;
          bestTail = node.tail;
        }
      }
      if (best < 0) continue;
      let end = (words[best]!.index ?? 0) + words[best]![0].length;
      if (bestTail && text.startsWith(bestTail, end)) end += bestTail.length;
      // A name wins over a number in the same place (a marka like "ZK-786" stays whole).
      out += scrubNumbers(text.slice(done, start)) + placeholderFor('name', text.slice(start, end));
      done = end;
      i = best;
    }
    return out + scrubNumbers(text.slice(done));
  };

  const restore = (text: string): string =>
    text.replace(PLACEHOLDER, (whole, kind: string, n: string) => byPlaceholder.get(`${kind.toLowerCase()} ${n}`) ?? whole);

  const scrubPath = (path: string): string => scrub(path.replace(UUID, ':id'));

  return { scrub, restore, scrubPath };
}

const CACHE_TTL_MS = 5 * 60_000;
const namesCache = new Map<string, { expires: number; names: string[] }>();

/**
 * Every name this facility holds that a person might type: clients (both spellings), staff, owners,
 * drivers, whoever collected goods, and markas. Model queries only: `users` is row-level secured.
 */
export async function loadScrubNames(db: PrismaClient, facilityId: string): Promise<string[]> {
  const cached = namesCache.get(facilityId);
  if (cached && cached.expires > Date.now()) return cached.names;

  const [parties, employees, users, partners, drivers, collectors, markas] = await Promise.all([
    db.party.findMany({ where: { facilityId }, select: { name: true, nameUrdu: true } }),
    db.employee.findMany({ where: { facilityId }, select: { name: true, nameUrdu: true } }),
    db.user.findMany({ where: { facilityId }, select: { name: true, nameUrdu: true } }),
    db.partner.findMany({ where: { facilityId }, select: { name: true } }),
    db.gatePass.findMany({ where: { facilityId, driverName: { not: null } }, select: { driverName: true }, distinct: ['driverName'] }),
    db.outboundEvent.findMany({
      where: { facilityId, collectedByName: { not: null } },
      select: { collectedByName: true },
      distinct: ['collectedByName'],
    }),
    db.lot.findMany({ where: { facilityId, marka: { not: null } }, select: { marka: true }, distinct: ['marka'] }),
  ]);

  const names = [
    ...parties.flatMap((p) => [p.name, p.nameUrdu]),
    ...employees.flatMap((e) => [e.name, e.nameUrdu]),
    ...users.flatMap((u) => [u.name, u.nameUrdu]),
    ...partners.map((p) => p.name),
    ...drivers.map((d) => d.driverName),
    ...collectors.map((c) => c.collectedByName),
    ...markas.map((l) => l.marka),
  ].filter((n): n is string => typeof n === 'string' && n.trim() !== '');

  namesCache.set(facilityId, { expires: Date.now() + CACHE_TTL_MS, names });
  return names;
}

/** Tests only: forget cached names so fixtures created mid-run are seen. */
export function clearScrubNamesCache(): void {
  namesCache.clear();
}
