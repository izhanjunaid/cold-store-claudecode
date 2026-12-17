import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AssistantAskRequest, AssistantFeedbackRequest } from '@coldchain/shared';
import { sendSuccess } from '../../common/response';
import { AssistantService } from './assistant.service';
import { loadGuide } from './guide';

/** Help (docs/33): explain and guide. Every role holds assistant.use by default; the owner may revoke it. */
export async function assistantRoutes(app: FastifyInstance) {
  const service = new AssistantService(app.prisma, loadGuide());
  const guard = [app.authenticate, app.requirePermission('assistant.use')];

  app.route({
    method: 'POST',
    url: '/v1/assistant/ask',
    preHandler: guard,
    schema: { body: AssistantAskRequest },
    handler: async (request, reply) => {
      const permissions = [...(await app.ensurePermissions(request))];
      const user = request.user!;
      const result = await service.ask(
        { facilityId: user.facilityId, role: user.role, permissions },
        request.body as z.infer<typeof AssistantAskRequest>,
      );
      return sendSuccess(reply, result);
    },
  });

  app.route({
    method: 'POST',
    url: '/v1/assistant/feedback',
    preHandler: guard,
    schema: { body: AssistantFeedbackRequest },
    handler: async (request, reply) => {
      await service.feedback(request.user!.facilityId, request.body as z.infer<typeof AssistantFeedbackRequest>);
      return sendSuccess(reply, { ok: true });
    },
  });

  app.route({
    method: 'GET',
    url: '/v1/assistant/status',
    preHandler: guard,
    handler: async (request, reply) => sendSuccess(reply, await service.status(request.user!.facilityId)),
  });
}
