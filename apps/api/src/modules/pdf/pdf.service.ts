import Handlebars from 'handlebars';
import { readFileSync } from 'fs';
import { join } from 'path';

// Register equality helper used in the template
Handlebars.registerHelper('eq', (a: unknown, b: unknown) => a === b);

/** Facility `number_format`. en-PK groups internationally; only en-IN is lakh/crore. */
export type PdfNumberLocale = 'en-PK' | 'en-IN';

export const DEFAULT_PDF_LOCALE: PdfNumberLocale = 'en-PK';

/**
 * `{{money x}}` — the only way an amount should reach a PDF.
 *
 * Templates previously interpolated raw numbers, so an invoice printed
 * `1234567.5` and a salary slip `45000`. Two decimals always: these are
 * documents a customer or an employee is handed and reconciles against, and a
 * dropped trailing zero reads as a different number.
 *
 * The locale is read from the render root rather than module state, so two
 * facilities rendering concurrently cannot pick up each other's setting.
 */
Handlebars.registerHelper('money', function (value: unknown, options: Handlebars.HelperOptions) {
  if (value === null || value === undefined || value === '') return '—';
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return '—';
  const locale = (options?.data?.root?.numberLocale as PdfNumberLocale) ?? DEFAULT_PDF_LOCALE;
  return n.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
});

export interface StorageReceiptData {
  /** The unit the goods are counted in ("Bags", "Crates") and its Urdu name; "Bags" when absent. */
  unitLabel?: string;
  unitLabelUrdu?: string | null;
  // Facility
  facilityName: string;
  /** Address, phone and tax number in one line (storeContact); absent = not printed. */
  facilityContact?: string | null;
  facilityCity: string;
  // Lot
  lotNumber: string;
  inboundDate: string;
  entryDate: string;
  // Owner
  ownerName: string;
  ownerNameUrdu: string | null;
  // Commodity
  commodityName: string;
  varietyName: string | null;
  // Quantities & weight (null when none was recorded or the facility hides weights, docs/27)
  quantityBags: number;
  acceptedWeightKg: number | null;
  declaredWeightKg: number | null;
  weightDisputeFlag: boolean;
  weightDisputeNote: string | null;
  // Quality
  qualityGradeInbound: string | null;
  // Chamber
  chamberName: string;
  // Rate plan
  ratePlanName: string;
  rateAmountPkr: number;
  rateType: string;
  // Vehicle & operator
  vehicleNumber: string | null;
  operatorName: string;
  // Book type
  bookType: string;
  // Marka (goods-identification mark on the bardana/crates)
  marka?: string | null;
}

export interface TransferAcknowledgmentData {
  /** The unit the goods are counted in ("Bags", "Crates") and its Urdu name; "Bags" when absent. */
  unitLabel?: string;
  unitLabelUrdu?: string | null;
  facilityName: string;
  /** Address, phone and tax number in one line (storeContact); absent = not printed. */
  facilityContact?: string | null;
  facilityCity: string;
  parentLotNumber: string;
  childLotNumber: string | null;
  fromPartyName: string;
  fromPartyNameUrdu: string | null;
  toPartyName: string;
  toPartyNameUrdu: string | null;
  commodityName: string;
  varietyName: string | null;
  quantityBags: number;
  transferPricePkr: number | null;
  effectiveDate: string;
  operatorName: string;
  notes: string | null;
  transferType: 'FULL' | 'PARTIAL';
}

export interface DispatchNoteData {
  /** The unit the goods are counted in ("Bags", "Crates") and its Urdu name; "Bags" when absent. */
  unitLabel?: string;
  unitLabelUrdu?: string | null;
  facilityName: string;
  /** Address, phone and tax number in one line (storeContact); absent = not printed. */
  facilityContact?: string | null;
  facilityCity: string;
  dispatchNoteNumber: string;
  lotNumber: string;
  outboundDate: string;
  withdrawalType: string;
  commodityName: string;
  quantityWithdrawnBags: number;
  outboundWeightKg: number | null;
  receivingPartyName: string | null;
  vehicleNumber: string | null;
  marka?: string | null;
  operatorName: string;
}

let _template: HandlebarsTemplateDelegate | null = null;
let _transferTemplate: HandlebarsTemplateDelegate | null = null;
let _dispatchNoteTemplate: HandlebarsTemplateDelegate | null = null;

function getTemplate(): HandlebarsTemplateDelegate {
  if (!_template) {
    const templatePath = join(__dirname, 'templates', 'storage-receipt.html');
    const source = readFileSync(templatePath, 'utf-8');
    _template = Handlebars.compile(source);
  }
  return _template;
}

function getTransferTemplate(): HandlebarsTemplateDelegate {
  if (!_transferTemplate) {
    const templatePath = join(__dirname, 'templates', 'transfer-acknowledgment.html');
    const source = readFileSync(templatePath, 'utf-8');
    _transferTemplate = Handlebars.compile(source);
  }
  return _transferTemplate;
}

function getDispatchNoteTemplate(): HandlebarsTemplateDelegate {
  if (!_dispatchNoteTemplate) {
    const templatePath = join(__dirname, 'templates', 'dispatch-note.html');
    const source = readFileSync(templatePath, 'utf-8');
    _dispatchNoteTemplate = Handlebars.compile(source);
  }
  return _dispatchNoteTemplate;
}

export function renderStorageReceiptHtml(
  data: StorageReceiptData,
  numberLocale: PdfNumberLocale = DEFAULT_PDF_LOCALE,
): string {
  return getTemplate()({ ...data, numberLocale });
}

export function renderTransferAcknowledgmentHtml(
  data: TransferAcknowledgmentData,
  numberLocale: PdfNumberLocale = DEFAULT_PDF_LOCALE,
): string {
  return getTransferTemplate()({ ...data, numberLocale });
}

// ---------------------------------------------------------------------------
// The print engine. Chromium is started once and kept; each paper opens a page
// in it and closes the page. Starting it for every paper cost about two seconds
// a print (docs/31 D-3), which the munshi waits through at the desk.
// ---------------------------------------------------------------------------
type PdfOptions = {
  format: 'A4' | 'A5';
  printBackground?: boolean;
  landscape?: boolean;
  margin?: { top: string; bottom: string; left: string; right: string };
};
type PrintBrowser = {
  connected?: boolean;
  isConnected?: () => boolean;
  newPage: () => Promise<{
    setContent: (html: string, o: { waitUntil: 'load' }) => Promise<unknown>;
    pdf: (o: PdfOptions) => Promise<Uint8Array>;
    close: () => Promise<void>;
  }>;
  close: () => Promise<void>;
};
let printBrowser: Promise<PrintBrowser> | null = null;

async function sharedBrowser(): Promise<PrintBrowser> {
  if (printBrowser) {
    const live = await printBrowser.catch(() => null);
    if (live && (live.connected ?? live.isConnected?.() ?? false)) return live;
  }
  // Lazy import, so tests that mock this module need no Chromium. A browser that
  // died (or never started) is replaced on the next print.
  printBrowser = import('puppeteer').then(
    (puppeteer) =>
      puppeteer.default.launch({ headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox'] }) as unknown as PrintBrowser,
  );
  return printBrowser;
}

/**
 * The store's own details under its name on every paper (docs/32 section 2.9): address,
 * phone and tax number, as the owner typed them on the Settings screen. Empty parts are
 * left out; a store that typed none prints as before.
 */
export function storeContact(
  facility: { address?: string | null; phone?: string | null; gstNumber?: string | null } | null | undefined,
): string | null {
  if (!facility) return null;
  const parts = [
    facility.address?.trim(),
    facility.phone?.trim() ? `Tel ${facility.phone.trim()}` : '',
    facility.gstNumber?.trim() ? `NTN / STRN ${facility.gstNumber.trim()}` : '',
  ].filter(Boolean);
  return parts.length ? parts.join('  ·  ') : null;
}

export async function htmlToPdf(html: string, options: PdfOptions): Promise<Buffer> {
  const browser = await sharedBrowser();
  const page = await browser.newPage();
  try {
    // The papers load nothing from the network (fonts and styles are inline), so the page is
    // ready at 'load'. Waiting for the network to go idle only added half a second to every print.
    await page.setContent(html, { waitUntil: 'load' });
    return Buffer.from(await page.pdf(options));
  } finally {
    await page.close().catch(() => undefined);
  }
}

/** Stop the print engine (server shutdown, tests). */
export async function closePrintEngine(): Promise<void> {
  const browser = await printBrowser?.catch(() => null);
  printBrowser = null;
  await browser?.close().catch(() => undefined);
}

export async function renderStorageReceipt(
  data: StorageReceiptData,
  numberLocale: PdfNumberLocale = DEFAULT_PDF_LOCALE,
): Promise<Buffer> {
  const html = renderStorageReceiptHtml(data, numberLocale);

  return htmlToPdf(html, { format: 'A5', printBackground: true, margin: { top: '10mm', bottom: '10mm', left: '10mm', right: '10mm' } });
}

export async function renderTransferAcknowledgment(
  data: TransferAcknowledgmentData,
  numberLocale: PdfNumberLocale = DEFAULT_PDF_LOCALE,
): Promise<Buffer> {
  const html = renderTransferAcknowledgmentHtml(data, numberLocale);

  return htmlToPdf(html, { format: 'A5', printBackground: true, margin: { top: '10mm', bottom: '10mm', left: '10mm', right: '10mm' } });
}

export function renderDispatchNoteHtml(data: DispatchNoteData): string {
  return getDispatchNoteTemplate()(data);
}

export async function renderDispatchNote(data: DispatchNoteData): Promise<Buffer> {
  const html = renderDispatchNoteHtml(data);

  return htmlToPdf(html, { format: 'A5', printBackground: true, margin: { top: '10mm', bottom: '10mm', left: '10mm', right: '10mm' } });
}

export interface InvoicePdfData {
  facilityName: string;
  /** Address, phone and tax number in one line (storeContact); absent = not printed. */
  facilityContact?: string | null;
  facilityCity: string;
  invoiceNumber: string;
  lotNumber: string;
  billingPartyName: string;
  invoiceDate: string;
  periodStart: string;
  periodEnd: string;
  subTotalPkr: number;
  discountLabel: string | null;
  discountAmountPkr: number;
  gstRate: number;
  /** The rule the bill was taxed under; "GST" when absent (bills made before rules). */
  taxLabel?: string | null;
  gstAmountPkr: number;
  totalPkr: number;
  amountPaidPkr: number;
  balanceDuePkr: number;
  status: string;
  isDraft: boolean;
  lineItems: {
    lineType: string;
    description: string;
    quantity: number;
    unitPricePkr: number;
    amountPkr: number;
  }[];
}

let _invoiceTemplate: HandlebarsTemplateDelegate | null = null;

function getInvoiceTemplate(): HandlebarsTemplateDelegate {
  if (!_invoiceTemplate) {
    const templatePath = join(__dirname, 'templates', 'invoice.html');
    const source = readFileSync(templatePath, 'utf-8');
    _invoiceTemplate = Handlebars.compile(source);
  }
  return _invoiceTemplate;
}

export function renderInvoiceHtml(
  data: InvoicePdfData,
  numberLocale: PdfNumberLocale = DEFAULT_PDF_LOCALE,
): string {
  return getInvoiceTemplate()({ ...data, numberLocale });
}

export async function renderInvoice(
  data: InvoicePdfData,
  numberLocale: PdfNumberLocale = DEFAULT_PDF_LOCALE,
): Promise<Buffer> {
  const html = renderInvoiceHtml(data, numberLocale);

  return htmlToPdf(html, { format: 'A5', printBackground: true, margin: { top: '10mm', bottom: '10mm', left: '10mm', right: '10mm' } });
}

export interface PartyStatementData {
  facilityName: string;
  /** Address, phone and tax number in one line (storeContact); absent = not printed. */
  facilityContact?: string | null;
  facilityCity: string;
  partyName: string;
  partyNameUrdu: string | null;
  partyType: string;
  cnic: string | null;
  bookType: string;
  fromDate: string | null;
  toDate: string | null;
  generatedAt: string;
  openingBalancePkr: number;
  totalDebitPkr: number;
  totalCreditPkr: number;
  closingBalancePkr: number;
  entries: Array<{
    date: string;
    type: string;
    reference: string | null;
    description: string;
    debitPkr: number;
    creditPkr: number;
    balancePkr: number;
  }>;
}

let _partyStatementTemplate: HandlebarsTemplateDelegate | null = null;

function getPartyStatementTemplate(): HandlebarsTemplateDelegate {
  if (!_partyStatementTemplate) {
    const templatePath = join(__dirname, 'templates', 'party-statement.html');
    const source = readFileSync(templatePath, 'utf-8');
    _partyStatementTemplate = Handlebars.compile(source);
  }
  return _partyStatementTemplate;
}

export function renderPartyStatementHtml(
  data: PartyStatementData,
  numberLocale: PdfNumberLocale = DEFAULT_PDF_LOCALE,
): string {
  return getPartyStatementTemplate()({ ...data, numberLocale });
}

export async function renderPartyStatement(
  data: PartyStatementData,
  numberLocale: PdfNumberLocale = DEFAULT_PDF_LOCALE,
): Promise<Buffer> {
  const html = renderPartyStatementHtml(data, numberLocale);

  return htmlToPdf(html, { format: 'A5', printBackground: true, margin: { top: '10mm', bottom: '10mm', left: '10mm', right: '10mm' } });
}

// ============================================================================
// Phase 11 — Deferred PDFs (salary slip, loan acknowledgment, gate pass receipt)
// ============================================================================

async function htmlToA5Pdf(html: string): Promise<Buffer> {
  return htmlToPdf(html, { format: 'A5', printBackground: true, margin: { top: '10mm', bottom: '10mm', left: '10mm', right: '10mm' } });
}

export interface SalarySlipData {
  /** A DRAFT or REVERSED run's slip is watermarked: it is not a record of pay. */
  status: 'DRAFT' | 'FINALIZED' | 'PAID' | 'REVERSED';
  facilityName: string;
  /** Address, phone and tax number in one line (storeContact); absent = not printed. */
  facilityContact?: string | null;
  runNumber: string;
  payrollPeriod: string;
  employeeName: string;
  employeeNameUrdu: string | null;
  employeeCnic: string | null;
  employeeDesignation: string | null;
  daysWorked: number | null;
  grossPay: number;
  eobiEmployee: number;
  incomeTax: number;
  advanceRecovery: number;
  netPay: number;
}

let _salarySlipTemplate: HandlebarsTemplateDelegate | null = null;
function getSalarySlipTemplate(): HandlebarsTemplateDelegate {
  if (!_salarySlipTemplate) {
    const templatePath = join(__dirname, 'templates', 'salary-slip.html');
    const source = readFileSync(templatePath, 'utf-8');
    _salarySlipTemplate = Handlebars.compile(source);
  }
  return _salarySlipTemplate;
}

export function renderSalarySlipHtml(
  data: SalarySlipData,
  numberLocale: PdfNumberLocale = DEFAULT_PDF_LOCALE,
): string {
  return getSalarySlipTemplate()({ ...data, numberLocale });
}

export async function renderSalarySlip(
  data: SalarySlipData,
  numberLocale: PdfNumberLocale = DEFAULT_PDF_LOCALE,
): Promise<Buffer> {
  return htmlToA5Pdf(renderSalarySlipHtml(data, numberLocale));
}

export interface LoanAcknowledgmentData {
  facilityName: string;
  /** Address, phone and tax number in one line (storeContact); absent = not printed. */
  facilityContact?: string | null;
  facilityCity: string;
  loanNumber: string;
  partyName: string;
  partyNameUrdu: string | null;
  issueDate: string;
  principalPkr: number;
  sourceAssetAccountCode: string;
  journalEntryId: string | null;
  notes: string | null;
}

let _loanAckTemplate: HandlebarsTemplateDelegate | null = null;
function getLoanAcknowledgmentTemplate(): HandlebarsTemplateDelegate {
  if (!_loanAckTemplate) {
    const templatePath = join(__dirname, 'templates', 'loan-acknowledgment.html');
    const source = readFileSync(templatePath, 'utf-8');
    _loanAckTemplate = Handlebars.compile(source);
  }
  return _loanAckTemplate;
}

export function renderLoanAcknowledgmentHtml(
  data: LoanAcknowledgmentData,
  numberLocale: PdfNumberLocale = DEFAULT_PDF_LOCALE,
): string {
  return getLoanAcknowledgmentTemplate()({ ...data, numberLocale });
}

export async function renderLoanAcknowledgment(
  data: LoanAcknowledgmentData,
  numberLocale: PdfNumberLocale = DEFAULT_PDF_LOCALE,
): Promise<Buffer> {
  return htmlToA5Pdf(renderLoanAcknowledgmentHtml(data, numberLocale));
}

export interface GatePassReceiptData {
  facilityName: string;
  /** Address, phone and tax number in one line (storeContact); absent = not printed. */
  facilityContact?: string | null;
  facilityCity: string;
  passNumber: string;
  direction: 'INWARD' | 'OUTWARD';
  vehicleNumber: string;
  driverName: string | null;
  driverPhone: string | null;
  biltyNumber: string | null;
  status: string;
  relatedLotNumber: string | null;
  relatedDispatchNoteNumber: string | null;
  /** Every withdrawal the truck carried (a truck may carry several lots). */
  withdrawals?: { dispatch_note_number: string | null; marka: string | null; owner_party_name: string | null }[];
  commodityName?: string | null;
  marka?: string | null;
  unitLabel?: string | null;
  declaredQuantity?: number | null;
  authorizedQuantity?: number | null;
  quantityMismatch?: boolean;
  depositorName?: string | null;
  ownerName?: string | null;
  createdAt: string;
  clearedAt: string | null;
  turnaroundLabel: string | null;
  notes: string | null;
}

let _gatePassReceiptTemplate: HandlebarsTemplateDelegate | null = null;
function getGatePassReceiptTemplate(): HandlebarsTemplateDelegate {
  if (!_gatePassReceiptTemplate) {
    const templatePath = join(__dirname, 'templates', 'gate-pass-receipt.html');
    const source = readFileSync(templatePath, 'utf-8');
    _gatePassReceiptTemplate = Handlebars.compile(source);
  }
  return _gatePassReceiptTemplate;
}

export function renderGatePassReceiptHtml(data: GatePassReceiptData): string {
  const hasGoodsInfo = Boolean(
    data.commodityName ||
      data.marka ||
      data.declaredQuantity != null ||
      data.authorizedQuantity != null ||
      data.depositorName ||
      data.ownerName ||
      data.quantityMismatch,
  );
  return getGatePassReceiptTemplate()({ ...data, hasGoodsInfo });
}

export async function renderGatePassReceipt(data: GatePassReceiptData): Promise<Buffer> {
  return htmlToA5Pdf(renderGatePassReceiptHtml(data));
}

/** The driver's load slip for a truck (fast-dispatch C2): lots, bills, receipts and credit. Never the guard's. */
export interface LoadSlipData {
  facilityName: string;
  /** Address, phone and tax number in one line (storeContact); absent = not printed. */
  facilityContact?: string | null;
  facilityCity: string;
  passNumber: string;
  vehicleNumber: string;
  driverName: string | null;
  arrivedAt: string;
  printedAt: string;
  printedBy: string;
  left: boolean;
  lines: {
    dispatchNoteNumber: string;
    lotNumber: string;
    marka: string | null;
    commodityName: string | null;
    ownerName: string | null;
    billingPartyName: string;
    bags: number;
    status: string;
    invoiceNumber: string | null;
    totalPkr: number | null;
    paidPkr: number | null;
  }[];
  receipts: { receiptNumber: string; mode: string; partyName: string; collectedBy: string; amountPkr: number }[];
  credit: { partyName: string; amountPkr: number; authorizedBy: string; standing: boolean }[];
  totalBags: number;
  totalBilledPkr: number;
  totalReceivedPkr: number;
  totalCreditPkr: number;
}

let _loadSlipTemplate: HandlebarsTemplateDelegate | null = null;

export function renderLoadSlipHtml(data: LoadSlipData, numberLocale: PdfNumberLocale = DEFAULT_PDF_LOCALE): string {
  if (!_loadSlipTemplate) {
    _loadSlipTemplate = Handlebars.compile(readFileSync(join(__dirname, 'templates', 'load-slip.html'), 'utf-8'));
  }
  return _loadSlipTemplate({ ...data, numberLocale });
}

export async function renderLoadSlip(data: LoadSlipData, numberLocale: PdfNumberLocale = DEFAULT_PDF_LOCALE): Promise<Buffer> {
  return htmlToA5Pdf(renderLoadSlipHtml(data, numberLocale));
}

// ============================================================================
// Phase 14 — Rooms & Racks (placement slip, rack labels)
// ============================================================================

export interface PlacementSlipData {
  /** The unit the goods are counted in ("Bags", "Crates") and its Urdu name; "Bags" when absent. */
  unitLabel?: string;
  unitLabelUrdu?: string | null;
  facilityName: string;
  /** Address, phone and tax number in one line (storeContact); absent = not printed. */
  facilityContact?: string | null;
  facilityCity: string;
  lotNumber: string;
  ownerName: string;
  commodityName: string;
  varietyName: string | null;
  marka: string | null;
  roomName: string;
  placements: { rackName: string; bags: number }[];
  unplacedBags: number;
  totalBags: number;
  operatorName: string;
  generatedAt: string;
}

let _placementSlipTemplate: HandlebarsTemplateDelegate | null = null;
function getPlacementSlipTemplate(): HandlebarsTemplateDelegate {
  if (!_placementSlipTemplate) {
    const templatePath = join(__dirname, 'templates', 'placement-slip.html');
    const source = readFileSync(templatePath, 'utf-8');
    _placementSlipTemplate = Handlebars.compile(source);
  }
  return _placementSlipTemplate;
}

export function renderPlacementSlipHtml(data: PlacementSlipData): string {
  return getPlacementSlipTemplate()(data);
}

export async function renderPlacementSlip(data: PlacementSlipData): Promise<Buffer> {
  return htmlToA5Pdf(renderPlacementSlipHtml(data));
}

export interface RackLabelsData {
  facilityName: string;
  /** Address, phone and tax number in one line (storeContact); absent = not printed. */
  facilityContact?: string | null;
  roomName: string;
  racks: { name: string; maxCapacityBags: number }[];
}

let _rackLabelsTemplate: HandlebarsTemplateDelegate | null = null;
function getRackLabelsTemplate(): HandlebarsTemplateDelegate {
  if (!_rackLabelsTemplate) {
    const templatePath = join(__dirname, 'templates', 'rack-labels.html');
    const source = readFileSync(templatePath, 'utf-8');
    _rackLabelsTemplate = Handlebars.compile(source);
  }
  return _rackLabelsTemplate;
}

export function renderRackLabelsHtml(data: RackLabelsData): string {
  return getRackLabelsTemplate()(data);
}

/** Rack labels print on A4 — four large cut-out labels per sheet. */
export async function renderRackLabels(data: RackLabelsData): Promise<Buffer> {
  const html = renderRackLabelsHtml(data);

  return htmlToPdf(html, { format: 'A4', printBackground: true, margin: { top: '10mm', bottom: '10mm', left: '10mm', right: '10mm' } });
}
