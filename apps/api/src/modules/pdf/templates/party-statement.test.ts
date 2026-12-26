import { describe, it, expect } from 'vitest';
import { renderPartyStatementHtml, type PartyStatementData } from '../pdf.service';

const base: PartyStatementData = {
  facilityName: 'Test Cold Store', facilityCity: 'Lahore', partyName: 'Haji Aslam', partyNameUrdu: null,
  partyType: 'FARMER', cnic: null, bookType: 'PACCI', fromDate: null, toDate: null, generatedAt: '2026-12-24T09:00:00Z',
  openingBalancePkr: 0, totalDebitPkr: 0, totalCreditPkr: 0, closingBalancePkr: 12000, entries: [],
  peshgiOutstandingPkr: 0, totalOwedPkr: 12000, hisab: null,
};

/** The paper the client is handed must say what the screen says. */
describe('the printed party statement', () => {
  it('prints unpaid peshgi and the total owed, as the screen shows them', () => {
    const html = renderPartyStatementHtml({ ...base, peshgiOutstandingPkr: 50000, totalOwedPkr: 62000 });
    expect(html).toContain('Peshgi unpaid');
    expect(html).toContain('50,000');
    expect(html).toContain('62,000');
  });

  it('leaves both out when there is no peshgi, and the hisab when the statement is for the past', () => {
    const html = renderPartyStatementHtml(base);
    expect(html).not.toContain('Peshgi unpaid');
    expect(html).not.toContain('To settle today');
  });

  it('prints the hisab: goods in store with their rent, the parts and the sum', () => {
    const html = renderPartyStatementHtml({
      ...base,
      hisab: {
        as_of: '2026-12-24',
        goods: [{
          lot_id: '00000000-0000-0000-0000-0000000000aa', lot_number: 'LOT-77', marka: 'HA', owner_party_name: 'Haji Aslam',
          commodity_name: 'Potato', bags: 340, since: '2026-11-01', rent_pkr: 27200,
        }],
        later_dated_pkr: 0, unbilled_rent_pkr: 27200, draft_bills_pkr: 1500, advance_held_pkr: 5000, settle_today_pkr: 35700,
      },
    });
    for (const text of ['LOT-77', '340', '27,200', '1,500', '5,000', 'To settle today', '35,700']) expect(html).toContain(text);
  });

  it('says "In credit" when the store holds more than the client owes, never a minus to settle', () => {
    const html = renderPartyStatementHtml({
      ...base,
      hisab: { as_of: '2026-12-24', goods: [], later_dated_pkr: 12000, unbilled_rent_pkr: 0, draft_bills_pkr: 0, advance_held_pkr: 20000, settle_today_pkr: -8000 },
    });
    expect(html).toContain('In credit today');
    expect(html).toContain('>8,000.00<');
    expect(html).not.toContain('To settle today');
  });
});
