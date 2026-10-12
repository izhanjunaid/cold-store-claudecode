import { describe, it, expect } from 'vitest';
import { renderDispatchNoteHtml } from '../pdf.service';
import type { DispatchNoteData } from '../pdf.service';

const SAMPLE: DispatchNoteData = {
  facilityName: 'Test Cold Store',
  facilityCity: 'Lahore',
  dispatchNoteNumber: 'DN-260510-0001',
  lotNumber: 'LOT-260410-0001',
  outboundDate: '2026-05-10',
  withdrawalType: 'PARTIAL',
  commodityName: 'POTATO',
  quantityWithdrawnBags: 50,
  outboundWeightKg: 1000,
  receivingPartyName: 'Khan Traders',
  vehicleNumber: 'LHR-1234',
  operatorName: 'Test Operator',
};

describe('dispatch-note template', () => {
  it('renders without throwing', () => {
    const html = renderDispatchNoteHtml(SAMPLE);
    expect(html).toBeTruthy();
    expect(typeof html).toBe('string');
  });

  it('includes the lot number and dispatch note number', () => {
    const html = renderDispatchNoteHtml(SAMPLE);
    expect(html).toContain('LOT-260410-0001');
    expect(html).toContain('DN-260510-0001');
  });

  it('shows the marka when present', () => {
    const html = renderDispatchNoteHtml({ ...SAMPLE, marka: 'ABC FARMS' });
    expect(html).toContain('ABC FARMS');
    expect(html).toContain('Marka');
  });

  it('hides the marka row when absent', () => {
    const html = renderDispatchNoteHtml({ ...SAMPLE, marka: null });
    expect(html).not.toContain('Marka');
  });

  it('is titled as the Outward Gate Pass', () => {
    expect(renderDispatchNoteHtml(SAMPLE)).toContain('Outward Gate Pass');
  });

  it('prints one labelled page per copy', () => {
    const html = renderDispatchNoteHtml({ ...SAMPLE, copies: ['Party', 'Driver', 'Office'] });
    expect(html.match(/class="gp-copy"/g)).toHaveLength(3);
    expect(html).toContain('Party copy');
    expect(html).toContain('Driver copy');
    expect(html).toContain('Office copy');
    // the pass number is on every page, not just the first
    expect(html.match(/DN-260510-0001/g)!.length).toBeGreaterThanOrEqual(3);
    // exactly one document
    expect(html.match(/<body>/g)).toHaveLength(1);
    expect(html.match(/<\/html>/g)).toHaveLength(1);
  });

  it('renders a single plain page when no copies are given', () => {
    const html = renderDispatchNoteHtml(SAMPLE);
    expect(html).not.toContain('class="gp-copy"');
    expect(html).not.toContain(' copy</div>');
  });

  it('shows driver, phone and bilty when present', () => {
    const html = renderDispatchNoteHtml({
      ...SAMPLE,
      driverName: 'Aslam',
      driverPhone: '0300-1112223',
      biltyNumber: 'BLT-77',
    });
    expect(html).toContain('Aslam');
    expect(html).toContain('0300-1112223');
    expect(html).toContain('BLT-77');
  });
});
