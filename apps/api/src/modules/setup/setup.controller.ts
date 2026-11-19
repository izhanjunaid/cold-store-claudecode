import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { sendSuccess } from '../../common/response';
import { TemplateService } from './template.service';

/** Setting up a new store (docs/32 Stage 9): the store templates. */
export async function setupRoutes(app: FastifyInstance) {
  const templates = new TemplateService(app.prisma);

  // GET /v1/setup/templates — the templates, and whether this store may still apply one.
  app.route({
    method: 'GET',
    url: '/v1/setup/templates',
    preHandler: [app.authenticate, app.requirePermission('settings.manage')],
    handler: async (request, reply) => sendSuccess(reply, await templates.list(request.user!.facilityId)),
  });

  // POST /v1/setup/templates/:id/apply — set up a new store from a template.
  app.route({
    method: 'POST',
    url: '/v1/setup/templates/:id/apply',
    preHandler: [app.authenticate, app.requirePermission('settings.manage')],
    schema: { params: z.object({ id: z.string().max(40) }) },
    handler: async (request, reply) => {
      const { id } = request.params as { id: string };
      return sendSuccess(reply.status(201), await templates.apply(request.user!.facilityId, request.user!.userId, id));
    },
  });
}
