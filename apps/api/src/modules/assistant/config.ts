import type { PrismaClient } from '@coldchain/db';
import { decryptSecret } from '../../common/crypto';

/** Internal key inside settings.assistant holding the encrypted relay token (write-only, like the SMTP password). */
export const RELAY_TOKEN_ENC_KEY = 'relay_token_enc';

/** Whether the owner switched Help on, and the store's relay token (null when none is saved). */
export async function readAssistantConfig(
  db: PrismaClient,
  facilityId: string,
): Promise<{ enabled: boolean; token: string | null }> {
  const facility = await db.facility.findUnique({ where: { id: facilityId }, select: { settings: true } });
  const settings = facility?.settings;
  const raw =
    settings && typeof settings === 'object' && !Array.isArray(settings)
      ? ((settings as Record<string, unknown>)['assistant'] as Record<string, unknown> | undefined)
      : undefined;
  const enc = raw?.[RELAY_TOKEN_ENC_KEY];
  return {
    enabled: raw?.['enabled'] === true,
    token: typeof enc === 'string' && enc ? decryptSecret(enc) : null,
  };
}
