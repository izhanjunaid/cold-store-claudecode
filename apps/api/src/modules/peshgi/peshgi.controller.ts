import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  IssuePeshgiRequest,
  RecordRepaymentRequest,
  WriteOffPeshgiRequest,
  PartyLoanListQuery,
} from '@coldchain/shared';
import { sendSuccess } from '../../common/response';
import { assertKatchiWriteAllowed } from '../accounting/book-gate';
import { Errors } from '../../common/errors';
import { JournalEntryService } from '../accounting/journal-entry.service';
import { PeriodLockService } from '../accounting/period-lock.service';
import { PeshgiService } from './peshgi.service';
import { renderLoanAcknowledgment } from '../pdf/pdf.service';
import { storeContact } from '../pdf/store-contact';
import { resolveFacilitySettings } from '../facility/facility.service';

const IdParam = z.object({ id: z.string().uuid() });
const FormatQuery = z.object({ format: z.enum(['json', 'pdf']).default('json') });

export async function peshgiRoutes(app: FastifyInstance) {
  const periodLock = new PeriodLockService(app.prisma);
  const journalEntry = new JournalEntryService(app.prisma, periodLock);
  const service = new PeshgiService(app.prisma, journalEntry);

  // GET /v1/loans — ACCOUNTANT+ read access (per docs/07:97)
  app.route({
    method: 'GET',
    url: '/v1/loans',
    preHandler: [app.authenticate, app.requirePermission('loans.view')],
    schema: { querystring: PartyLoanListQuery },
    handler: async (request, reply) => {
      const q = request.query as z.infer<typeof PartyLoanListQuery>;
      const data = await service.list(request.user!.facilityId, q);
      return sendSuccess(reply, data.data, data.meta);
    },
  });

  // POST /v1/loans/issue — OWNER only
  app.route({
    method: 'POST',
    url: '/v1/loans/issue',
    preHandler: [app.authenticate, app.requirePermission('loans.issue')],
    schema: { body: IssuePeshgiRequest },
    handler: async (request, reply) => {
      const body = request.body as z.infer<typeof IssuePeshgiRequest>;
      assertKatchiWriteAllowed(request.user!.role, body.book_type);
      const data = await service.issue(request.user!.facilityId, request.user!.userId, body);
      return sendSuccess(reply.status(201), data);
    },
  });

  // GET /v1/loans/:id
  app.route({
    method: 'GET',
    url: '/v1/loans/:id',
    preHandler: [app.authenticate, app.requirePermission('loans.view')],
    schema: { params: IdParam },
    handler: async (request, reply) => {
      const { id } = request.params as z.infer<typeof IdParam>;
      const data = await service.getById(request.user!.facilityId, id);
      return sendSuccess(reply, data);
    },
  });

  // POST /v1/loans/:id/repayments — MANAGER+ (per docs/07:98 "Record Peshgi Recovery")
  app.route({
    method: 'POST',
    url: '/v1/loans/:id/repayments',
    preHandler: [app.authenticate, app.requirePermission('loans.record_repayment')],
    schema: { params: IdParam, body: RecordRepaymentRequest },
    handler: async (request, reply) => {
      const { id } = request.params as z.infer<typeof IdParam>;
      const body = request.body as z.infer<typeof RecordRepaymentRequest>;
      const existing = await service.getById(request.user!.facilityId, id);
      assertKatchiWriteAllowed(request.user!.role, existing.book_type);
      const data = await service.recordRepayment(
        request.user!.facilityId,
        request.user!.userId,
        id,
        body,
      );
      return sendSuccess(reply.status(201), data);
    },
  });

  // POST /v1/loans/:id/write-off — OWNER only
  app.route({
    method: 'POST',
    url: '/v1/loans/:id/write-off',
    preHandler: [app.authenticate, app.requirePermission('loans.issue')],
    schema: { params: IdParam, body: WriteOffPeshgiRequest },
    handler: async (request, reply) => {
      const { id } = request.params as z.infer<typeof IdParam>;
      const body = request.body as z.infer<typeof WriteOffPeshgiRequest>;
      const existing = await service.getById(request.user!.facilityId, id);
      assertKatchiWriteAllowed(request.user!.role, existing.book_type);
      const data = await service.writeOff(
        request.user!.facilityId,
        request.user!.userId,
        id,
        body,
      );
      return sendSuccess(reply, data);
    },
  });

  // GET /v1/loans/:id/acknowledgment?format=json|pdf
  app.route({
    method: 'GET',
    url: '/v1/loans/:id/acknowledgment',
    preHandler: [app.authenticate, app.requirePermission('loans.view')],
    schema: { params: IdParam, querystring: FormatQuery },
    handler: async (request, reply) => {
      const { id } = request.params as z.infer<typeof IdParam>;
      const { format } = request.query as z.infer<typeof FormatQuery>;
      const facilityId = request.user!.facilityId;
      const loan = await service.getById(facilityId, id);

      if (format === 'pdf') {
        const [facility, party] = await Promise.all([
          app.prisma.facility.findUnique({
            where: { id: facilityId },
            select: { name: true, city: true, settings: true, address: true, phone: true, gstNumber: true },
          }),
          app.prisma.party.findUnique({
            where: { id: loan.party_id },
            select: { name: true, nameUrdu: true },
          }),
        ]);
        if (!facility || !party) throw Errors.PARTY_NOT_FOUND();
        const numberLocale = resolveFacilitySettings(facility.settings).number_format;
        const buf = await renderLoanAcknowledgment({
          facilityName: facility.name,
          facilityCity: facility.city,
          facilityContact: storeContact(facility),
          loanNumber: loan.loan_number,
          partyName: party.name,
          partyNameUrdu: party.nameUrdu,
          issueDate: loan.issue_date,
          principalPkr: loan.principal_pkr,
          sourceAssetAccountCode: loan.source_asset_account_code,
          journalEntryId: loan.issue_journal_entry_id,
          notes: loan.notes,
        }, numberLocale);
        reply
          .header('content-type', 'application/pdf')
          .header(
            'content-disposition',
            `inline; filename="${loan.loan_number}-acknowledgment.pdf"`,
          );
        return reply.send(buf);
      }

      return sendSuccess(reply, {
        loan_number: loan.loan_number,
        party_id: loan.party_id,
        party_name: loan.party_name,
        issue_date: loan.issue_date,
        principal_pkr: loan.principal_pkr,
        source_asset_account_code: loan.source_asset_account_code,
        journal_entry_id: loan.issue_journal_entry_id,
        notes: loan.notes,
        format: 'json',
      });
    },
  });
}
