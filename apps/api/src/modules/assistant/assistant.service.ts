import type { PrismaClient } from '@coldchain/db';
import {
  PERMISSION_REGISTRY,
  businessDate,
  type AssistantAskRequestType,
  type AssistantAskResponseType,
  type AssistantFeedbackRequestType,
  type AssistantStatusResponseType,
} from '@coldchain/shared';
import { readAssistantConfig } from './config';
import type { Guide, GuideSection } from './guide';
import { buildMessages, readGuideTool, FALLBACK_ANSWER } from './prompt';
import { AssistantErrors, callRelay, postToRelay, relayUrl, type ChatMessage, type ToolCall } from './relay-client';
import { createScrubber, loadScrubNames } from './scrub';
import { settingsOn } from '../facility/settings-store';

export interface AssistantUser {
  facilityId: string;
  role: string;
  /** The user's effective permission keys. */
  permissions: string[];
}

/** The relay refuses a longer question. Placeholders can make a scrubbed one longer than what was typed. */
const MAX_QUESTION = 4000;

/**
 * Help (docs/33): explain and guide only. Every string sent to the relay goes through the scrubber
 * first; store records are never read here. One request per question, plus at most one more when the
 * model asks to read another guide section.
 */
export class AssistantService {
  constructor(
    private prisma: PrismaClient,
    private guide: Guide,
    private relay: typeof callRelay = callRelay,
    private post: typeof postToRelay = postToRelay,
  ) {}

  async ask(user: AssistantUser, req: AssistantAskRequestType): Promise<AssistantAskResponseType> {
    const config = await readAssistantConfig(this.prisma, user.facilityId);
    if (!config.enabled || !config.token) throw AssistantErrors.OFF();

    const settings = await settingsOn(this.prisma, user.facilityId);
    const s = createScrubber(await loadScrubNames(this.prisma, user.facilityId), this.guide.words);
    const history = req.history.map((t) => ({ role: t.role, text: s.scrub(t.text) }));
    const path = s.scrubPath(req.page.path);
    const errorCode = req.page.error_code ? s.scrub(req.page.error_code) : undefined;
    const keys = new Set(user.permissions);

    const messages = buildMessages({
      guide: this.guide,
      path,
      role: user.role,
      permissionLabels: PERMISSION_REGISTRY.filter((p) => keys.has(p.key)).map((p) => p.label),
      screens: req.screens.map((x) => ({ label: s.scrub(x.label), href: s.scrubPath(x.href) })),
      storeWords: Object.fromEntries(Object.entries(settings.words ?? {}).map(([k, v]) => [k, s.scrub(String(v))])),
      today: businessDate(),
      pageTitle: s.scrub(req.page.title),
      errorCode,
      errorMessage: req.page.error_message ? s.scrub(req.page.error_message) : undefined,
      history,
    });
    const tools = [readGuideTool(this.guide)];
    const meta = {
      version: process.env['COLDCHAIN_VERSION'] ?? 'dev',
      screen: path,
      ...(errorCode ? { error_code: errorCode } : {}),
      question: history[history.length - 1]!.text.slice(0, MAX_QUESTION),
    };

    const first = await this.relay(config.token, { messages, tools, meta });
    let text = (first.message.content ?? '').trim();
    const section = this.requestedSection(first.message.tool_calls);
    if (section) {
      const call = first.message.tool_calls![0]!;
      const follow: ChatMessage[] = [
        ...messages,
        { role: 'assistant', content: first.message.content ?? null, tool_calls: [call] },
        { role: 'tool', tool_call_id: call.id, content: section.body },
      ];
      try {
        // A second tool round is not followed: the free quota allows one extra request at most.
        const second = await this.relay(config.token, { messages: follow, tools, meta: { ...meta, insight_id: first.insight_id } });
        text = (second.message.content ?? '').trim() || text;
      } catch (err) {
        // Keep what the model had already said; with nothing said, the person is told the real reason.
        if (!text) throw err;
      }
    }

    const answer = text ? s.restore(text) : FALLBACK_ANSWER;
    return { answer, insight_id: first.insight_id || null };
  }

  /** The guide section of a single, well-formed read_guide call; anything else is ignored. */
  private requestedSection(calls: ToolCall[] | undefined): GuideSection | undefined {
    if (!calls || calls.length !== 1 || calls[0]!.function.name !== 'read_guide') return undefined;
    try {
      const args = JSON.parse(calls[0]!.function.arguments) as { section_id?: unknown };
      return typeof args.section_id === 'string' ? this.guide.byId(args.section_id) : undefined;
    } catch {
      return undefined;
    }
  }

  /** 👍/👎 on an answer. A relay that cannot be reached loses the vote, never the person's work. */
  async feedback(facilityId: string, req: AssistantFeedbackRequestType): Promise<void> {
    const config = await readAssistantConfig(this.prisma, facilityId);
    if (!config.enabled || !config.token) throw AssistantErrors.OFF();
    try {
      await this.post(config.token, '/v1/feedback', { insight_id: req.insight_id, helpful: req.helpful });
    } catch {
      /* offline or refused: the vote is dropped */
    }
  }

  async status(facilityId: string): Promise<AssistantStatusResponseType> {
    const config = await readAssistantConfig(this.prisma, facilityId);
    return { enabled: config.enabled, configured: config.token !== null && relayUrl() !== '' };
  }
}
