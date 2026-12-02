import { describe, it, expect } from 'vitest';
import { taxOnGoods, taxRulesOf } from '@coldchain/shared';

const POTATO = '00000000-0000-0000-0000-000000000100';
const APPLE = '00000000-0000-0000-0000-000000000101';
const ICE = '00000000-0000-0000-0000-000000000199';

describe('tax rules (docs/32 section 2.8)', () => {
  it('no rules and no old switch: no tax', () => {
    expect(taxOnGoods({}, POTATO)).toEqual({ ratePct: 0, label: null });
    expect(taxOnGoods({ tax_rules: [], gst_registered: false, gst_default_rate: 18 }, POTATO).ratePct).toBe(0);
  });

  it('a store still on the old single rate keeps it, printed as GST', () => {
    const old = { gst_registered: true, gst_default_rate: 5 };
    expect(taxRulesOf(old)).toHaveLength(1);
    expect(taxOnGoods(old, POTATO)).toEqual({ ratePct: 5, label: 'GST' });
    // Registered with no rate typed is no longer 18%: it is nothing until a rate is saved.
    expect(taxOnGoods({ gst_registered: true, gst_default_rate: 0 }, POTATO).ratePct).toBe(0);
  });

  it('a rule for all goods taxes every bill and prints its authority and name', () => {
    const punjab = { tax_rules: [{ name: 'sales tax on services', authority: 'PRA', rate_pct: 8, goods: 'ALL' as const }] };
    expect(taxOnGoods(punjab, POTATO)).toEqual({ ratePct: 8, label: 'PRA sales tax on services' });
    expect(taxOnGoods(punjab, null).ratePct).toBe(8);
  });

  it('a rule that lists goods taxes only those: fresh produce stays exempt', () => {
    // Sindh: storage of fresh fruit and vegetables is exempt, other goods are taxed.
    const sindh = { tax_rules: [{ name: 'sales tax on services', authority: 'SRB', rate_pct: 15, goods: [ICE] }] };
    expect(taxOnGoods(sindh, POTATO).ratePct).toBe(0);
    expect(taxOnGoods(sindh, APPLE).label).toBeNull();
    expect(taxOnGoods(sindh, ICE)).toEqual({ ratePct: 15, label: 'SRB sales tax on services' });
  });

  it('saved rules replace the old switch, and two rules that both apply are added', () => {
    const s = {
      gst_registered: true,
      gst_default_rate: 18,
      tax_rules: [
        { name: 'sales tax', authority: 'PRA', rate_pct: 8, goods: 'ALL' as const },
        { name: 'cess', authority: '', rate_pct: 1, goods: [POTATO] },
      ],
    };
    expect(taxOnGoods(s, POTATO)).toEqual({ ratePct: 9, label: 'PRA sales tax + cess' });
    expect(taxOnGoods(s, APPLE)).toEqual({ ratePct: 8, label: 'PRA sales tax' });
  });
});
