import type { PrismaClient } from '@coldchain/db';

/**
 * The trust boundary of the Help assistant (docs/33). Nothing leaves the box for the relay unless it
 * has gone through `scrub`: names this store holds, and any single word of them, become `[name N]`;
 * numbers become `[num N]`; and `restore` puts them back into the answer the person reads.
 *
 * What it cannot promise (Settings → Assistant says so): a name spelled differently from the records,
 * a name of two letters, one that is also an everyday word, and an amount written in words
 * ("dedh lakh") pass through.
 */
export interface Scrubber {
  scrub(text: string): string;
  restore(text: string): string;
  scrubPath(path: string): string;
}

const MIN_NAME_LENGTH = 3;
/** Between two words of one name, at most this many separator characters (spaces, dots, slashes). */
const MAX_GAP = 4;
const WORDS = /[\p{L}\p{M}\p{Nd}]+/gu;
/** Digits joined by a comma, a dot or a space on the same line are one number: 1,50,000. */
const NUMBERS = /\p{Nd}+(?:[.,\t \u00a0]\p{Nd}+)*/gu;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const PLACEHOLDER = /\[\s*(name|num)[\s_-]*(\p{Nd}+)\s*\]/giu;

const count = (s: string, re: RegExp) => (s.match(re) ?? []).length;
const normalize = (s: string) => s.trim().replace(/\s+/g, ' ');
/** For comparing words only: no case, no vowel marks, and Arabic-keyboard letters read as the Urdu ones. */
const fold = (word: string) =>
  /^[a-z0-9]*$/i.test(word) // most names: nothing to fold, and 5,000 of them are read for each question
    ? word.toLowerCase()
    : word.normalize('NFKD').replace(/\p{M}/gu, '').replace(/[يى]/g, 'ی').replace(/ك/g, 'ک').replace(/ه/g, 'ہ').toLowerCase();

/** The words of a text, as the scrubber compares them. */
export const wordsOf = (text: string): string[] => (text.match(WORDS) ?? []).map(fold);

/** Everyday words that also turn up in names of people and firms: "din" is a day, and half of "Siraj Din". */
const EVERYDAY = new Set(
  wordsOf(
    'din mal maal aur and the for new old son sons bros brothers trader traders company enterprise enterprises agency ' +
      'commission agent agents fruit fruits sabzi mandi cold store stores pvt ltd limited punjab sindh pakistan ' +
      'مال اور اینڈ سنز برادرز ٹریڈر ٹریڈرز کمپنی ایجنسی کمیشن ایجنٹ فروٹ سبزی منڈی کولڈ سٹور اسٹور پنجاب سندھ پاکستان',
  ),
);

/** A word trie of the names: matching walks the text's words once, however many names share a first word. */
interface TrieNode {
  next: Map<string, TrieNode>;
  /** Set where a name ends: the punctuation it ends with, e.g. the ')' of 'A.K. Traders (Pvt)'. */
  tail?: string;
}

function buildTrie(names: string[], keep: ReadonlySet<string>): TrieNode {
  const root: TrieNode = { next: new Map() };
  const add = (words: string[], tail: string) => {
    // An everyday word on its own stays, even where a login is called "Gate".
    if (words.length === 1 && (EVERYDAY.has(words[0]!) || keep.has(words[0]!))) return;
    let node = root;
    for (const w of words) {
      let child = node.next.get(w);
      if (!child) node.next.set(w, (child = { next: new Map() }));
      node = child;
    }
    if (node.tail === undefined || tail.length > node.tail.length) node.tail = tail;
  };

  for (const raw of names) {
    const name = normalize(raw);
    if (count(name, /[\p{L}\p{Nd}]/gu) < MIN_NAME_LENGTH) continue;
    const words = [...name.matchAll(WORDS)];
    const last = words[words.length - 1]!;
    const folded = words.map((w) => fold(w[0]));
    add(folded, name.slice(last.index + last[0].length));
    // People say "Aslam", not "Haji Muhammad Aslam & Sons": each word of the name goes too.
    for (const w of folded) if (count(w, /\p{L}/gu) >= MIN_NAME_LENGTH) add([w], '');
  }
  return root;
}

/** The "2." of a numbered list. Help's own earlier answers go back as history and stay readable. */
function isStepNumber(text: string, at: number, digits: string): boolean {
  const lineStart = text.lastIndexOf('\n', at - 1) + 1;
  const after = at + digits.length;
  return digits.length <= 2 && text.slice(lineStart, at).trim() === '' && /^[.)]\s/.test(text.slice(after, after + 2));
}

/** `keep`: words (as `wordsOf` gives them) that are never removed on their own: the guide's vocabulary. */
export function createScrubber(names: string[], keep: ReadonlySet<string> = new Set()): Scrubber {
  const root = buildTrie(names, keep);

  const byValue = new Map<string, string>(); // kind + folded value → placeholder
  const byPlaceholder = new Map<string, string>(); // "name 1" → original text
  const counters = { name: 0, num: 0 };

  const placeholderFor = (kind: 'name' | 'num', value: string): string => {
    const key = `${kind}:${fold(normalize(value))}`;
    const existing = byValue.get(key);
    if (existing) return existing;
    counters[kind] += 1;
    const label = `${kind} ${counters[kind]}`;
    byValue.set(key, `[${label}]`);
    byPlaceholder.set(label, value);
    return `[${label}]`;
  };

  const scrubNumbers = (text: string, from: number, to: number): string =>
    text.slice(from, to).replace(NUMBERS, (m, at: number) => (isStepNumber(text, from + at, m) ? m : placeholderFor('num', m)));

  const scrub = (text: string): string => {
    const words = [...text.matchAll(WORDS)];
    let out = '';
    let done = 0; // text before this index is already in `out`
    for (let i = 0; i < words.length; i++) {
      const start = words[i]!.index;
      // The longest name starting at this word.
      let node: TrieNode | undefined = root;
      let best = -1;
      let bestTail = '';
      for (let j = i; j < words.length && node; j++) {
        if (j > i && words[j]!.index - (words[j - 1]!.index + words[j - 1]![0].length) > MAX_GAP) break;
        node = node.next.get(fold(words[j]![0]));
        if (node?.tail !== undefined) {
          best = j;
          bestTail = node.tail;
        }
      }
      if (best < 0) continue;
      let end = words[best]!.index + words[best]![0].length;
      if (bestTail && text.startsWith(bestTail, end)) end += bestTail.length;
      // A name wins over a number in the same place (a marka like "ZK-786" goes whole).
      out += scrubNumbers(text, done, start) + placeholderFor('name', text.slice(start, end));
      done = end;
      i = best;
    }
    return out + scrubNumbers(text, done, text.length);
  };

  const restore = (text: string): string =>
    text.replace(PLACEHOLDER, (whole, kind: string, digits: string) => {
      const n = [...digits].map((d) => d.codePointAt(0)! & 0xf).join(''); // ۱ and ١ as well as 1
      return byPlaceholder.get(`${kind.toLowerCase()} ${n}`) ?? whole;
    });

  const scrubPath = (path: string): string => scrub(path.replace(UUID, ':id'));

  return { scrub, restore, scrubPath };
}

/**
 * Every name this facility holds that a person might type: the store's own, clients (both spellings), staff, owners,
 * drivers, whoever collected goods, and markas. Model queries only: `users` and `facilities` are row-level secured.
 * Read afresh for each question, so a client added a minute ago is covered.
 */
export async function loadScrubNames(db: PrismaClient, facilityId: string): Promise<string[]> {
  const [store, parties, employees, users, partners, drivers, collectors, markas] = await Promise.all([
    db.facility.findUnique({ where: { id: facilityId }, select: { name: true } }),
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

  return [
    store?.name,
    ...parties.flatMap((p) => [p.name, p.nameUrdu]),
    ...employees.flatMap((e) => [e.name, e.nameUrdu]),
    ...users.flatMap((u) => [u.name, u.nameUrdu]),
    ...partners.map((p) => p.name),
    ...drivers.map((d) => d.driverName),
    ...collectors.map((c) => c.collectedByName),
    ...markas.map((l) => l.marka),
  ].filter((n): n is string => typeof n === 'string' && n.trim() !== '');
}
