'use client';

import { useCallback, useContext, useSyncExternalStore } from 'react';
import { QueryClient, QueryClientContext, useQuery } from '@tanstack/react-query';
import { apiClient } from '@/lib/api-client';
import { qk } from '@/lib/query-keys';

/**
 * The words on screen (docs/32 section 2.9).
 *
 * Screens are written in English and read their labels through `t('Owner party')`. Two
 * things can change what is shown:
 *   - the language: Urdu for the munshi's screens, chosen per person (kept on his own
 *     computer), with the store's default behind it;
 *   - the store's own word for a thing: a store that says "Chamber" for "Room" sets that
 *     once on the Settings screen and every screen that uses `t` follows.
 *
 * A phrase with no Urdu here shows in English, so a screen is never blank. The Urdu was
 * written by the developer and has not been checked by a munshi: see docs/30.
 */
export type Language = 'en' | 'ur';

export const URDU: Record<string, string> = {
  // Arrival (amad)
  'New Inbound Lot': 'نئی آمد',
  Consignment: 'مال کی آمد',
  Goods: 'مال',
  'Storage & Logistics': 'ذخیرہ اور گاڑی',
  'Rack Placement (optional)': 'ریک میں جگہ (اختیاری)',
  'Owner party': 'مالک',
  'Bill a different party': 'بل کسی اور کے نام',
  'Billing party': 'بل والی پارٹی',
  'Book type': 'کھاتے کی قسم',
  Commodity: 'جنس',
  Variety: 'قسم',
  Quantity: 'تعداد',
  'Accepted weight': 'تولا ہوا وزن',
  'Declared weight': 'بتایا ہوا وزن',
  'Dispute note': 'وزن کے فرق کی وجہ',
  'Inbound date': 'آمد کی تاریخ',
  'Marka / brand mark': 'مارکہ',
  Notes: 'نوٹ',
  'Quality grade': 'درجہ',
  'Rate plan': 'کرایہ',
  Room: 'کمرہ',
  'Vehicle number': 'گاڑی نمبر',
  // Withdrawal (nikasi)
  Lot: 'لاٹ',
  Owner: 'مالک',
  'Current Balance': 'موجودہ مال',
  'Pick from': 'یہاں سے اٹھائیں',
  'Withdrawal type': 'نکاسی کی قسم',
  Partial: 'کچھ مال',
  Full: 'سارا مال',
  'Outbound date': 'نکاسی کی تاریخ',
  'Receiving party': 'مال لینے والا',
  'Dispatch Desk': 'نکاسی ڈیسک',
  // Help assistant (docs/33). Unchecked Urdu: written by the developer, not yet read by a munshi.
  'Help': 'مدد',
  'Ask Help': 'مدد سے پوچھیں',
  'Send': 'بھیجیں',
  'Typing…': 'لکھ رہا ہے…',
  'Helpful': 'مفید',
  'Not helpful': 'مفید نہیں',
  'Type in English, Urdu or Roman Urdu…': 'انگریزی، اردو یا رومن اردو میں لکھیں…',
  'Ask how to do something on this screen, or why something was refused.': 'اس سکرین پر کوئی کام کیسے کریں، یا کوئی کام کیوں رُکا، پوچھیں۔',
  'Help is switched off. The owner can switch it on in Settings → Assistant.': 'مدد بند ہے۔ مالک اسے سیٹنگز ← اسسٹنٹ میں چالو کر سکتا ہے۔',
  'Help cannot be reached right now. Check the internet, or try again in a few minutes. Everything else in ColdChain keeps working.': 'مدد سے ابھی رابطہ نہیں ہو رہا۔ انٹرنیٹ دیکھیں، یا چند منٹ بعد دوبارہ کوشش کریں۔ کولڈ چین کا باقی سب کام چلتا رہے گا۔',
  "Today's free questions are used up. Try again tomorrow.": 'آج کے مفت سوال ختم ہو گئے۔ کل دوبارہ پوچھیں۔',
  'Help could not answer right now. Please try again.': 'مدد ابھی جواب نہیں دے سکی۔ دوبارہ کوشش کریں۔',
  'Your question goes to a free AI service and to the ColdChain developer. Names this store has on record, and numbers, are removed first.': 'آپ کا سوال ایک مفت اے آئی سروس اور کولڈ چین بنانے والے کو جاتا ہے۔ اس سٹور کے ریکارڈ میں موجود نام اور نمبر پہلے ہٹا دیے جاتے ہیں۔',
  'Help assistant': 'مدد (اسسٹنٹ)',
  'Help assistant on': 'مدد چالو ہے',
  'Connection code': 'کنکشن کوڈ',
  Saved: 'محفوظ ہے',
  Save: 'محفوظ کریں',
  'Help settings saved': 'مدد کی سیٹنگ محفوظ ہو گئی',
  'Enter the connection code first.': 'پہلے کنکشن کوڈ لکھیں۔',
  'Given by the ColdChain developer. Leave empty to keep the saved code.': 'یہ کولڈ چین بنانے والا دیتا ہے۔ محفوظ کوڈ رکھنے کے لیے خالی چھوڑ دیں۔',
  'Answers questions about ColdChain in English, Urdu and Roman Urdu.': 'کولڈ چین کے بارے میں انگریزی، اردو اور رومن اردو میں سوالوں کے جواب دیتا ہے۔',
  'When this is on, questions typed into Help are sent to a free AI service and to the ColdChain developer. Names this store has on record (clients, staff, drivers, markas) and numbers are removed first. A name spelled differently from your records, a two-letter name, a name that is also an everyday word, or an amount written in words, is not removed. Store records are never sent.': 'جب یہ چالو ہو تو مدد میں لکھے گئے سوال ایک مفت اے آئی سروس اور کولڈ چین بنانے والے کو جاتے ہیں۔ اس سٹور کے ریکارڈ میں موجود نام (گاہک، عملہ، ڈرائیور، مارکے) اور نمبر پہلے ہٹا دیے جاتے ہیں۔ ریکارڈ سے مختلف ہجے والا نام، دو حرفی نام، ایسا نام جو عام لفظ بھی ہو، یا الفاظ میں لکھی رقم، نہیں ہٹتی۔ سٹور کا ریکارڈ کبھی نہیں بھیجا جاتا۔',
};

const KEY = 'coldchain.language';
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};
const stored = (): Language | null => {
  try {
    const v = window.localStorage.getItem(KEY);
    return v === 'ur' || v === 'en' ? v : null;
  } catch {
    return null;
  }
};

/** The person's own choice of language, kept on this computer. */
export function setLanguage(lang: Language) {
  try {
    window.localStorage.setItem(KEY, lang);
  } catch {
    /* private mode: the choice lasts for this page only */
  }
  listeners.forEach((fn) => fn());
}

interface WordSettings {
  settings?: { language?: Language; words?: Record<string, string> };
}
const detached = new QueryClient();

export function useWords() {
  const client = useContext(QueryClientContext);
  const { data } = useQuery(
    {
      queryKey: qk.facility.me,
      queryFn: () => apiClient<WordSettings>('/v1/facilities/me'),
      staleTime: 5 * 60 * 1000,
      enabled: client !== undefined,
    },
    client ?? detached,
  );
  const own = useSyncExternalStore(subscribe, stored, () => null);
  const lang: Language = own ?? data?.settings?.language ?? 'en';
  const words = data?.settings?.words;

  const t = useCallback(
    (phrase: string): string => {
      // The store's own word wins in either language; then Urdu; then the phrase itself.
      const renamed = words?.[phrase];
      if (renamed) return renamed;
      return lang === 'ur' ? (URDU[phrase] ?? phrase) : phrase;
    },
    [lang, words],
  );
  return { t, lang };
}

/** A phrase in JSX: `<T>Owner</T>`. */
export function T({ children }: { children: string }) {
  return <>{useWords().t(children)}</>;
}
