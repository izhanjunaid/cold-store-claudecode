import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { sendSuccess } from '../../common/response';
import { ImportRequest } from '@coldchain/shared';
import { TemplateService } from './template.service';
import { ImportService } from './import.service';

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

  // POST /v1/setup/import/:kind — clients (parties) or stock already in the rooms, from the
  // store's old records. dry_run checks every row and writes nothing.
  const importer = new ImportService(app.prisma);
  app.route({
    method: 'POST',
    url: '/v1/setup/import/:kind',
    preHandler: [app.authenticate, app.requirePermission('settings.manage')],
    schema: { params: z.object({ kind: z.enum(['parties', 'stock', 'peshgi']) }), body: ImportRequest },
    handler: async (request, reply) => {
      const { kind } = request.params as { kind: string };
      const body = request.body as z.infer<typeof ImportRequest>;
      const user = { userId: request.user!.userId, role: request.user!.role };
      return sendSuccess(reply, await importer.run(request.user!.facilityId, user, kind, body.rows, body.dry_run));
    },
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
