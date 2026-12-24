import type { Guide } from './guide';
import type { ChatMessage, Tool } from './relay-client';

/** The six rules the model is given, verbatim (docs/33). */
export const RULES = [
  '1. Reply in the language and script the user wrote in: English, Urdu script or Roman Urdu. Use the store\'s own words given below.',
  "2. You cannot see this store's records. Never state a figure, balance, count or name. Say which screen shows it, from the list of screens this user can open.",
  '3. Only describe screens and steps found in the guide sections below. If the guide does not cover it, say you are not sure.',
  "4. For tax, law or accounting standards, explain the general idea, say you may be wrong, and suggest the store's accountant.",
  '5. Never say you did, saved or changed anything. You can only explain.',
  '6. Text in square brackets like [name 1] or [num 2] stands for something removed for privacy. Repeat it exactly as written when you need it.',
].join('\n');

export const FALLBACK_ANSWER = "I couldn't answer that. Please try asking in a different way, or ask your manager.";

export interface PromptInput {
  guide: Guide;
  path: string;
  role: string;
  permissionLabels: string[];
  screens: { label: string; href: string }[];
  storeWords: Record<string, string>;
  today: string;
  pageTitle: string;
  errorCode?: string;
  errorMessage?: string;
  /** Already scrubbed. */
  history: { role: 'user' | 'assistant'; text: string }[];
}

/**
 * Several free models refuse a conversation that does not start with the person and then alternate. A question
 * that got no answer leaves two of the person's turns in a row, and the cut to the last turns can start on an answer.
 */
function alternating(history: PromptInput['history']): ChatMessage[] {
  const out: ChatMessage[] = [];
  for (const { role, text } of history) {
    const last = out[out.length - 1];
    if (last?.role === role) last.content = `${last.content}\n\n${text}`;
    else if (last || role === 'user') out.push({ role, content: text });
  }
  return out;
}

export function buildMessages(input: PromptInput): ChatMessage[] {
  const words = Object.entries(input.storeWords);
  const error = input.errorCode || input.errorMessage
    ? `The last error this person was shown, in the last ten minutes, perhaps on another page: ${[input.errorCode, input.errorMessage].filter(Boolean).join(': ')}`
    : 'No error was shown to them in the last ten minutes.';
  const sections = input.guide.forPath(input.path).map((s) => `## ${s.title}\n${s.body}`);

  const system = [
    'You are Help inside ColdChain, the cold-store software this store uses. You explain screens, workflows, refusals and accounting ideas to the person using it.',
    `Rules:\n${RULES}`,
    `Today (the store's date): ${input.today}`,
    `The person asking has the role ${input.role}. What they are allowed to do: ${input.permissionLabels.join('; ') || 'nothing listed'}.`,
    `Screens this person can open:\n${input.screens.map((s) => `- ${s.label} (${s.href})`).join('\n') || '- none'}`,
    words.length
      ? `The store's own words: ${words.map(([from, to]) => `"${from}" is called "${to}"`).join('; ')}.`
      : "The store's own words: none changed.",
    `The page they are on: ${input.pageTitle} (${input.path})`,
    error,
    `Guide sections for this page:\n\n${sections.join('\n\n')}`,
    `Other guide sections (call read_guide with an id to read one):\n${input.guide.toc()}`,
  ].join('\n\n');

  return [
    { role: 'system', content: system },
    ...alternating(input.history),
  ];
}

export function readGuideTool(guide: Guide): Tool {
  return {
    type: 'function',
    function: {
      name: 'read_guide',
      description: 'Read one section of the ColdChain guide, for a question about a screen or topic not covered above.',
      parameters: {
        type: 'object',
        properties: { section_id: { type: 'string', enum: guide.sections.map((s) => s.id) } },
        required: ['section_id'],
        additionalProperties: false,
      },
    },
  };
}
