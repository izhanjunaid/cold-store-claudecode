import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  ClearOutwardRequest,
  GateExitRequest,
  GatePassListQuery,
  LinkLotRequest,
  LogInwardRequest,
  LogOutwardRequest,
} from '@coldchain/shared';
import { sendSuccess } from '../../common/response';
import { Errors } from '../../common/errors';
import { GatePassRepository } from './gate-pass.repository';
import { GatePassService } from './gate-pass.service';
import { GateDeskService } from './gate-desk.service';
import { renderGatePassReceipt } from '../pdf/pdf.service';

const IdParam = z.object({ id: z.string().uuid() });
const LookupQuery = z.object({ number: z.string().trim().min(1).max(40) });
const FormatQuery = z.object({ format: z.enum(['json', 'pdf']).default('json') });

const LogOutwardWithCreditAuth = LogOutwardRequest.extend({
  credit_authorization: z.boolean().optional(),
});

function formatTurnaround(seconds: number | null): string | null {
  if (seconds === null) return null;
  const mins = Math.floor(seconds / 60);
  const hrs = Math.floor(mins / 60);
  const remMin = mins % 60;
  if (hrs > 0) return `${hrs}h ${remMin}m`;
  return `${mins}m`;
}

export async function gatePassRoutes(app: FastifyInstance) {
  const service = new GatePassService(app.prisma, new GatePassRepository(app.prisma));
  const desk = new GateDeskService(app.prisma);

  // The guard's desk: the printed inward/outward document IS the gate pass.
  // GET /v1/gate/lookup?number=LOT-… | DN-…
  app.route({
    method: 'GET',
    url: '/v1/gate/lookup',
    preHandler: [app.authenticate, app.requirePermission('gate_passes.log')],
    schema: { querystring: LookupQuery },
    handler: async (request, reply) => {
      const { number } = request.query as z.infer<typeof LookupQuery>;
      return sendSuccess(reply, await desk.lookup(request.user!.facilityId, number));
    },
  });

  // GET /v1/gate/recent — inward + outward passes of the last 48 hours
  app.route({
    method: 'GET',
    url: '/v1/gate/recent',
    preHandler: [app.authenticate, app.requirePermission('gate_passes.log')],
    handler: async (request, reply) => {
      return sendSuccess(reply, await desk.recent(request.user!.facilityId));
    },
  });

  // POST /v1/gate/outward/:id/exit — blocks until paid or a MANAGER+ authorises credit
  app.route({
    method: 'POST',
    url: '/v1/gate/outward/:id/exit',
    preHandler: [app.authenticate, app.requirePermission('gate_passes.log')],
    schema: { params: IdParam, body: GateExitRequest },
    handler: async (request, reply) => {
      const { id } = request.params as z.infer<typeof IdParam>;
      const body = request.body as z.infer<typeof GateExitRequest>;
      const data = await desk.exitOutward(
        request.user!.facilityId,
        request.user!.userId,
        request.user!.role,
        id,
        body,
      );
      return sendSuccess(reply, data);
    },
  });

  app.route({
    method: 'POST',
    url: '/v1/gate-passes/inward',
    preHandler: [app.authenticate, app.requirePermission('gate_passes.log')],
    schema: { body: LogInwardRequest },
    handler: async (request, reply) => {
      const body = request.body as z.infer<typeof LogInwardRequest>;
      const data = await service.logInward(
        request.user!.facilityId,
        request.user!.userId,
        body,
      );
      return sendSuccess(reply.status(201), data);
    },
  });

  app.route({
    method: 'POST',
    url: '/v1/gate-passes/outward',
    preHandler: [app.authenticate, app.requirePermission('gate_passes.log')],
    schema: { body: LogOutwardWithCreditAuth },
    handler: async (request, reply) => {
      const body = request.body as z.infer<typeof LogOutwardWithCreditAuth>;
      const data = await service.logOutward(
        request.user!.facilityId,
        request.user!.userId,
        request.user!.role,
        body,
      );
      return sendSuccess(reply.status(201), data);
    },
  });

  app.route({
    method: 'GET',
    url: '/v1/gate-passes',
    preHandler: [app.authenticate, app.requirePermission('gate_passes.log')],
    schema: { querystring: GatePassListQuery },
    handler: async (request, reply) => {
      const q = request.query as z.infer<typeof GatePassListQuery>;
      const data = await service.list(request.user!.facilityId, q);
      return sendSuccess(reply, data.data, data.meta);
    },
  });

  app.route({
    method: 'GET',
    url: '/v1/gate-passes/:id',
    preHandler: [app.authenticate, app.requirePermission('gate_passes.log')],
    schema: { params: IdParam },
    handler: async (request, reply) => {
      const { id } = request.params as z.infer<typeof IdParam>;
      const data = await service.getById(request.user!.facilityId, id);
      return sendSuccess(reply, data);
    },
  });

  app.route({
    method: 'PATCH',
    url: '/v1/gate-passes/:id/link-lot',
    preHandler: [app.authenticate, app.requirePermission('gate_passes.link_lot')],
    schema: { params: IdParam, body: LinkLotRequest },
    handler: async (request, reply) => {
      const { id } = request.params as z.infer<typeof IdParam>;
      const body = request.body as z.infer<typeof LinkLotRequest>;
      const data = await service.linkLot(request.user!.facilityId, id, body);
      return sendSuccess(reply, data);
    },
  });

  app.route({
    method: 'POST',
    url: '/v1/gate-passes/:id/outward',
    preHandler: [app.authenticate, app.requirePermission('gate_passes.log')],
    schema: { params: IdParam, body: ClearOutwardRequest },
    handler: async (request, reply) => {
      const { id } = request.params as z.infer<typeof IdParam>;
      const body = request.body as z.infer<typeof ClearOutwardRequest>;
      const data = await service.clearOutward(
        request.user!.facilityId,
        id,
        request.user!.role,
        body,
      );
      return sendSuccess(reply, data);
    },
  });

  // GET /v1/gate-passes/:id/receipt?format=json|pdf — SECURITY+
  app.route({
    method: 'GET',
    url: '/v1/gate-passes/:id/receipt',
    preHandler: [app.authenticate, app.requirePermission('gate_passes.log')],
    schema: { params: IdParam, querystring: FormatQuery },
    handler: async (request, reply) => {
      const { id } = request.params as z.infer<typeof IdParam>;
      const { format } = request.query as z.infer<typeof FormatQuery>;
      const facilityId = request.user!.facilityId;
      const pass = await service.getById(facilityId, id);

      if (format === 'pdf') {
        const facility = await app.prisma.facility.findUnique({
          where: { id: facilityId },
          select: { name: true, city: true },
        });
        if (!facility) throw Errors.GATE_PASS_NOT_FOUND();
        const buf = await renderGatePassReceipt({
          facilityName: facility.name,
          facilityCity: facility.city,
          passNumber: pass.pass_number,
          direction: pass.direction,
          vehicleNumber: pass.vehicle_number,
          driverName: pass.driver_name,
          driverPhone: pass.driver_phone,
          biltyNumber: pass.bilty_number,
          status: pass.status,
          relatedLotNumber: pass.related_lot_number ?? null,
          relatedDispatchNoteNumber: pass.related_dispatch_note_number ?? null,
          commodityName: pass.related_commodity_name ?? null,
          marka: pass.related_marka ?? null,
          unitLabel: pass.related_unit_label ?? null,
          declaredQuantity: pass.declared_quantity ?? null,
          authorizedQuantity: pass.authorized_quantity ?? null,
          quantityMismatch: pass.quantity_mismatch_flag,
          depositorName: pass.party_name ?? null,
          ownerName: pass.owner_party_name ?? null,
          createdAt: pass.created_at,
          clearedAt: pass.cleared_at,
          turnaroundLabel: formatTurnaround(pass.turnaround_seconds),
          notes: pass.notes,
        });
        reply
          .header('content-type', 'application/pdf')
          .header(
            'content-disposition',
            `inline; filename="${pass.pass_number}-receipt.pdf"`,
          );
        return reply.send(buf);
      }

      return sendSuccess(reply, pass);
    },
  });
}
