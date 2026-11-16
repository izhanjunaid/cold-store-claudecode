import { describe, it, expect } from 'vitest';
import { renderStorageReceiptHtml } from '../pdf.service';
import type { StorageReceiptData } from '../pdf.service';

const SAMPLE: StorageReceiptData = {
  facilityName: 'Test Cold Store',
  facilityCity: 'Lahore',
  lotNumber: 'LOT-260410-0001',
  inboundDate: '2026-04-10',
  entryDate: '2026-04-10',
  ownerName: 'Ghulam Hussain',
  ownerNameUrdu: 'غلام حسین',
  commodityName: 'POTATO',
  varietyName: 'Cardinal',
  quantityBags: 500,
  acceptedWeightKg: 10200,
  declaredWeightKg: 10500,
  weightDisputeFlag: true,
  weightDisputeNote: 'Moisture loss in transit',
  qualityGradeInbound: 'A',
  chamberName: 'Chamber B',
  ratePlanName: 'Potato Seasonal 2026',
  rateAmountPkr: 250,
  rateType: 'SEASONAL_PER_BAG',
  vehicleNumber: 'LHR-1234',
  operatorName: 'Test Operator',
  bookType: 'PACCI',
};

describe('storage-receipt template', () => {
  it('renders without throwing', () => {
    const html = renderStorageReceiptHtml(SAMPLE);
    expect(html).toBeTruthy();
    expect(typeof html).toBe('string');
  });

  it('includes the lot number', () => {
    const html = renderStorageReceiptHtml(SAMPLE);
    expect(html).toContain('LOT-260410-0001');
  });

  it('includes bilingual owner name', () => {
    const html = renderStorageReceiptHtml(SAMPLE);
    expect(html).toContain('Ghulam Hussain');
    expect(html).toContain('غلام حسین');
  });

  it('shows dispute banner when flag is true', () => {
    const html = renderStorageReceiptHtml(SAMPLE);
    expect(html).toContain('Weight Dispute');
    expect(html).toContain('Moisture loss in transit');
  });

  it('hides dispute banner when flag is false', () => {
    const html = renderStorageReceiptHtml({ ...SAMPLE, weightDisputeFlag: false, weightDisputeNote: null });
    expect(html).not.toContain('Weight Dispute');
  });

  it('contains quantity and commodity', () => {
    const html = renderStorageReceiptHtml(SAMPLE);
    expect(html).toContain('500');
    expect(html).toContain('POTATO');
    expect(html).toContain('Cardinal');
  });

  it('shows the marka when present', () => {
    const html = renderStorageReceiptHtml({ ...SAMPLE, marka: 'ABC FARMS' });
    expect(html).toContain('ABC FARMS');
    expect(html).toContain('Marka');
  });

  it('hides the marka row when absent', () => {
    const html = renderStorageReceiptHtml({ ...SAMPLE, marka: null });
    expect(html).not.toContain('Marka');
  });

  // Weight optional (docs/27): a lot with no weight, or a facility that hides weights.
  it('prints the weights when the lot has them', () => {
    const html = renderStorageReceiptHtml(SAMPLE);
    expect(html).toContain('Accepted Weight');
    expect(html).toContain('Quantity &amp; Weight');
    expect(html).toContain('10200 کلو');
  });

  it('prints no weight line or weight heading when the lot has none', () => {
    const html = renderStorageReceiptHtml({
      ...SAMPLE,
      acceptedWeightKg: null,
      declaredWeightKg: null,
      weightDisputeFlag: false,
      weightDisputeNote: null,
    });
    expect(html).not.toContain('Accepted Weight');
    expect(html).not.toContain('Declared Weight');
    expect(html).not.toContain('&amp; Weight');
    expect(html).not.toContain('کلو');
    expect(html).not.toContain('و وزن');
    expect(html).toContain('500'); // the bags still print
  });
});

describe('storage-receipt template — the unit of the goods (docs/32 2.4)', () => {
  it('says "Crates" for goods counted in crates', () => {
    const html = renderStorageReceiptHtml({ ...SAMPLE, commodityName: 'APPLE', unitLabel: 'Crates' });
    expect(html).toContain('Crates (Accepted)');
    expect(html).not.toContain('Bags (Accepted)');
  });

  it('keeps "Bags" when no unit is given', () => {
    expect(renderStorageReceiptHtml(SAMPLE)).toContain('Bags (Accepted)');
  });
});

describe("the store's own details on a paper (docs/32 section 2.9)", () => {
  it('builds one line from address, phone and tax number, leaving empty parts out', async () => {
    const { storeContact } = await import('../pdf.service');
    expect(storeContact({ address: '12 Multan Road', phone: '042-111', gstNumber: '1234567-8' })).toBe(
      '12 Multan Road  ·  Tel 042-111  ·  NTN / STRN 1234567-8',
    );
    expect(storeContact({ address: ' ', phone: '0300-1', gstNumber: null })).toBe('Tel 0300-1');
    expect(storeContact({ address: null, phone: null, gstNumber: null })).toBeNull();
    expect(storeContact(null)).toBeNull();
  });

  it('prints the line under the store name, and nothing when the store typed none', () => {
    const withIt = renderStorageReceiptHtml({ ...SAMPLE, facilityContact: '12 Multan Road  ·  Tel 042-111' });
    expect(withIt).toContain('12 Multan Road');
    expect(withIt.indexOf('12 Multan Road')).toBeGreaterThan(withIt.indexOf('Test Cold Store'));
    expect(renderStorageReceiptHtml(SAMPLE)).not.toContain('Tel ');
  });
});
