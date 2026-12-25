import Fastify from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import sensible from '@fastify/sensible';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import errorHandler from '../plugins/error-handler';
import facilityScope from '../plugins/facility-scope';
import authPlugin from '../plugins/auth';
import permissionsPlugin from '../plugins/permissions';
import mailPlugin from '../plugins/mail';
import blindRedactionPlugin from '../plugins/blind-redaction';
import errorCountsPlugin from '../modules/assistant/error-counts';
import type { MailConfig } from '../modules/mail/mail.service';
import { authRoutes } from '../modules/auth/auth.controller';
import { partyRoutes } from '../modules/party/party.controller';
import { creditApprovalRoutes } from '../modules/credit-approval/credit-approval.controller';
import { cashHandoverRoutes } from '../modules/cash-handover/cash-handover.controller';
import { chamberRoutes } from '../modules/chamber/chamber.controller';
import { commodityRoutes } from '../modules/commodity/commodity.controller';
import { partnerRoutes } from '../modules/partners/partner.controller';
import { ratePlanRoutes } from '../modules/rate-plan/rate-plan.controller';
import { serviceChargeRoutes } from '../modules/service-charge/service-charge.controller';
import { lotRoutes } from '../modules/lot/lot.controller';
import { ownershipTransferRoutes } from '../modules/ownership-transfer/ownership-transfer.controller';
import { outboundRoutes } from '../modules/outbound/outbound.controller';
import { invoiceRoutes } from '../modules/invoice/invoice.controller';
import { surchargeRoutes } from '../modules/surcharge/surcharge.controller';
import { paymentRoutes } from '../modules/payment/payment.controller';
import { accountingRoutes } from '../modules/accounting/accounting.controller';
import { receivablesAccountingRoutes } from '../modules/accounting/receivables.routes';
import { treasuryRoutes } from '../modules/accounting/treasury.routes';
import { fixedAssetRoutes } from '../modules/fixed-assets/fixed-asset.controller';
import { payrollRoutes } from '../modules/payroll/payroll.controller';
import { peshgiRoutes } from '../modules/peshgi/peshgi.controller';
import { employeeAdvanceRoutes } from '../modules/employee-advances/employee-advance.controller';
import { gatePassRoutes } from '../modules/gate-pass/gate-pass.controller';
import { reportingRoutes } from '../modules/reporting/reporting.controller';
import { userRoutes } from '../modules/user/user.controller';
import { facilityRoutes } from '../modules/facility/facility.controller';
import { setupRoutes } from '../modules/setup/setup.controller';
import { permissionsRoutes } from '../modules/permissions/permissions.controller';
import { auditRoutes } from '../modules/audit/audit.controller';
import { notificationRoutes } from '../modules/notifications/notifications.controller';
import { assistantRoutes } from '../modules/assistant/assistant.controller';
import { systemRoutes } from '../modules/system/system.controller';
import type { FastifyInstance } from 'fastify';

export const TEST_FACILITY_ID = '00000000-0000-0000-0000-000000000001';

// Every email "sent" by the test app lands here instead of going over SMTP.
export interface CapturedMail {
  config: MailConfig;
  from: string;
  to: string;
  subject: string;
  html: string;
}
export const sentMails: CapturedMail[] = [];

let app: FastifyInstance | null = null;

async function buildTestApp(): Promise<FastifyInstance> {
  const testApp = Fastify({ logger: false });
  testApp.setValidatorCompiler(validatorCompiler);
  testApp.setSerializerCompiler(serializerCompiler);
  await testApp.register(cors);
  await testApp.register(helmet);
  await testApp.register(sensible);
  await testApp.register(errorHandler);
  await testApp.register(facilityScope);
  await testApp.register(authPlugin);
  await testApp.register(permissionsPlugin);
  await testApp.register(blindRedactionPlugin);
  await testApp.register(errorCountsPlugin);
  await testApp.register(mailPlugin, {
    transportFactory: (config) => ({
      sendMail: async (opts) => {
        sentMails.push({ config, ...opts });
        return {};
      },
    }),
  });
  testApp.get('/health', async () => ({ success: true, data: { status: 'ok' } }));
  await testApp.register(authRoutes);
  await testApp.register(partyRoutes);
  await testApp.register(creditApprovalRoutes);
  await testApp.register(cashHandoverRoutes);
  await testApp.register(chamberRoutes);
  await testApp.register(commodityRoutes);
  await testApp.register(partnerRoutes);
  await testApp.register(ratePlanRoutes);
  await testApp.register(serviceChargeRoutes);
  await testApp.register(lotRoutes);
  await testApp.register(ownershipTransferRoutes);
  await testApp.register(outboundRoutes);
  await testApp.register(invoiceRoutes);
  await testApp.register(surchargeRoutes);
  await testApp.register(paymentRoutes);
  await testApp.register(accountingRoutes);
  await testApp.register(receivablesAccountingRoutes);
  await testApp.register(treasuryRoutes);
  await testApp.register(fixedAssetRoutes);
  await testApp.register(payrollRoutes);
  await testApp.register(peshgiRoutes);
  await testApp.register(employeeAdvanceRoutes);
  await testApp.register(gatePassRoutes);
  await testApp.register(reportingRoutes);
  await testApp.register(userRoutes);
  await testApp.register(facilityRoutes);
  await testApp.register(setupRoutes);
  await testApp.register(permissionsRoutes);
  await testApp.register(auditRoutes);
  await testApp.register(notificationRoutes);
  await testApp.register(assistantRoutes);
  await testApp.register(systemRoutes);
  return testApp;
}

export async function getTestApp(): Promise<FastifyInstance> {
  if (!app) {
    app = await buildTestApp();
    await app.ready();
  }
  return app;
}

export async function closeTestApp(): Promise<void> {
  if (app) {
    await app.close();
    app = null;
  }
}

const ROLE_EMAILS: Record<string, string> = {
  OWNER: 'admin@coldchain.pk',
  MANAGER: 'manager@coldchain.pk',
  ACCOUNTANT: 'accountant@coldchain.pk',
  OPERATOR: 'operator@coldchain.pk',
  SECURITY: 'security@coldchain.pk',
};

async function loginAs(testApp: FastifyInstance, email: string) {
  const res = await testApp.inject({
    method: 'POST',
    url: '/v1/auth/login',
    headers: { 'x-facility-id': TEST_FACILITY_ID },
    payload: { email, password: 'admin123' },
  });
  const body = JSON.parse(res.body);
  return {
    accessToken: body.data.access_token as string,
    refreshToken: body.data.refresh_token as string,
    user: body.data.user,
  };
}

export async function loginAsAdmin(testApp: FastifyInstance) {
  return loginAs(testApp, 'admin@coldchain.pk');
}

export async function loginAsRole(testApp: FastifyInstance, role: string) {
  const email = ROLE_EMAILS[role];
  if (!email) throw new Error(`Unknown role: ${role}`);
  return loginAs(testApp, email);
}

export function authHeaders(accessToken: string) {
  return {
    authorization: `Bearer ${accessToken}`,
    'x-facility-id': TEST_FACILITY_ID,
  };
}
