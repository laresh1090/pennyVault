# backend/test/unit/portal-rules.test.ts

Copy this file to `project/backend/test/unit/portal-rules.test.ts`. 145 lines. Generated from the real code: do not edit here.

```ts
import { describe, expect, it } from 'vitest';
import { day } from '../../src/lib/dates';
import { termsOf } from '../../src/services/collections-rules';
import { quote, quoteToJson } from '../../src/services/quote';
import { cardUsable, payoffQuote, type PayoffInstallment } from '../../src/services/portal-rules';
import { portalLink, portalToken, readPayToken, readPortalToken, payToken } from '../../src/lib/paylink';
import { A4, pdfText, renderPdf, textWidth, wrapText } from '../../src/lib/pdf';

const ctx = (feePaidBy: 'CUSTOMER' | 'MERCHANT') => ({
  rules: { allowedTenures: [4], markupBpsByTenure: { '4': 0 }, minFirstPaymentBps: 0, minPriceKobo: 0n, maxPriceKobo: null, feePaidBy },
  fees: { pvFeeBps: 150, pvFeeCapKobo: null },
  currency: 'NGN',
  start: day(2027, 1, 10),
});

function planOf(feePaidBy: 'CUSTOMER' | 'MERCHANT', discountBps: number, fees: object = { pvFeeBps: 150, pvFeeCapKobo: null }) {
  const q = quote(ctx(feePaidBy), 40_000_00n, 4); // 4 x 10,000.00
  const t = termsOf({ currency: 'NGN', rules: { earlyPayoffDiscountBps: discountBps, feePaidBy }, fees, quote: quoteToJson(q) });
  const installments: PayoffInstallment[] = q.schedule.map((l, i) => ({ sequence: l.sequence, status: i === 0 ? 'PAID' : 'UPCOMING', amountKobo: l.amountKobo, lateFeeKobo: 0n }));
  return { q, t, installments };
}

describe('termsOf (portal fields)', () => {
  it('reads the frozen payoff discount and PennyVault fee', () => {
    const { t } = planOf('MERCHANT', 1000, { pvFeeBps: 120, pvFeeCapKobo: '50000' });
    expect(t).toMatchObject({ earlyPayoffDiscountBps: 1000, feePaidBy: 'MERCHANT', fees: { pvFeeBps: 120, pvFeeCapKobo: 50000n } });
  });
  it('ignores broken values', () => {
    const { q } = planOf('MERCHANT', 0);
    const t = termsOf({ rules: { earlyPayoffDiscountBps: 9_000 }, fees: { pvFeeBps: -1, pvFeeCapKobo: 'x' }, quote: quoteToJson(q) });
    expect(t).toMatchObject({ earlyPayoffDiscountBps: 0, fees: { pvFeeBps: 0, pvFeeCapKobo: null } });
  });
});

describe('payoffQuote', () => {
  it('store pays the fee: what is left, minus the discount, plus late fees', () => {
    const { t, installments } = planOf('MERCHANT', 1000);
    installments[1] = { ...installments[1], status: 'OVERDUE', lateFeeKobo: 2_000_00n };
    const r = payoffQuote(t, installments)!;
    expect(r.sequences).toEqual([2, 3, 4]);
    expect(r.balanceKobo).toBe(30_000_00n);
    expect(r.discountKobo).toBe(3_000_00n);
    expect(r.lateFeesKobo).toBe(2_000_00n);
    expect(r.feeKobo).toBe(0n);
    expect(r.chargeKobo).toBe(29_000_00n);
    expect(r.pvFeeKobo).toBe(435_00n); // 1.5% of 29,000.00
    expect(r.scheduledKobo).toBe(32_000_00n);
    expect(r.savingKobo).toBe(3_000_00n);
  });

  it('customer pays the fee: one fee on the payoff, added on top', () => {
    const { t, installments, q } = planOf('CUSTOMER', 0);
    const r = payoffQuote(t, installments)!;
    expect(r.discountKobo).toBe(0n);
    expect(r.feeKobo).toBe(450_00n);
    expect(r.chargeKobo).toBe(30_450_00n);
    expect(r.scheduledKobo).toBe(q.schedule.slice(1).reduce((n, l) => n + l.chargeKobo, 0n));
    expect(r.savingKobo).toBe(r.scheduledKobo > r.chargeKobo ? r.scheduledKobo - r.chargeKobo : 0n);
  });

  it('nothing left: null; a saving is never negative', () => {
    const { t, installments } = planOf('MERCHANT', 0);
    expect(payoffQuote(t, installments.map((i) => ({ ...i, status: 'PAID' as const })))).toBeNull();
    const r = payoffQuote({ ...t, quote: { ...t.quote, schedule: [] } }, installments)!;
    expect(r.scheduledKobo).toBe(r.balanceKobo);
    expect(r.savingKobo).toBe(0n);
  });
});

describe('cardUsable', () => {
  const on = day(2027, 3, 15);
  it('works until the end of its expiry month', () => {
    expect(cardUsable({ expMonth: '03', expYear: '2027' }, on)).toBe(true);
    expect(cardUsable({ expMonth: '3', expYear: '27' }, on)).toBe(true);
    expect(cardUsable({ expMonth: '02', expYear: '2027' }, on)).toBe(false);
  });
  it('a missing, removed, one-time or broken card is not usable', () => {
    expect(cardUsable(null, on)).toBe(false);
    expect(cardUsable({ expMonth: '12', expYear: '2030', revokedAt: new Date() }, on)).toBe(false);
    expect(cardUsable({ expMonth: '12', expYear: '2030', reusable: false }, on)).toBe(false);
    expect(cardUsable({ expMonth: '13', expYear: '2030' }, on)).toBe(false);
    expect(cardUsable({ expMonth: 'xx', expYear: '2030' }, on)).toBe(false);
  });
});

describe('sign-in links', () => {
  const now = new Date('2027-01-06T10:00:00Z');
  it('sign in as one customer for 7 days', () => {
    const t = portalToken('cmxcust000abc', now);
    expect(readPortalToken(t, now)).toEqual({ ok: true, customerId: 'cmxcust000abc' });
    expect(readPortalToken(t, new Date('2027-01-13T09:59:00Z')).ok).toBe(true);
    expect(readPortalToken(t, new Date('2027-01-13T10:01:00Z'))).toEqual({ ok: false, reason: 'expired' });
    expect(portalLink('cmxcust000abc', 'cmxplan000xyz', now)).toMatch(/\/m\/cmxcust000abc\.[a-z0-9]+\.[a-f0-9]{32}\?plan=cmxplan000xyz$/);
    expect(portalLink('cmxcust000abc', undefined, now)).not.toContain('?');
  });
  it('a pay link is not a sign-in link, and the other way round', () => {
    expect(readPortalToken(payToken('cmxplan000xyz', now), now)).toEqual({ ok: false, reason: 'invalid' });
    expect(readPayToken(portalToken('cmxcust000abc', now), now)).toEqual({ ok: false, reason: 'invalid' });
    expect(readPortalToken('nope', now)).toEqual({ ok: false, reason: 'invalid' });
  });
});

describe('pdf', () => {
  it('keeps only characters the built-in fonts have', () => {
    expect(pdfText('₦114,400 · “paid” – é ✓')).toBe('NGN 114,400 · "paid" - é ?');
  });
  it('measures and wraps text', () => {
    expect(textWidth('0000', 10)).toBeCloseTo(22.24);
    expect(textWidth('✓', 10)).toBeCloseTo(5.56);
    expect(textWidth('é\t', 10)).toBeCloseTo(11.12); // outside the width table: an average width
    expect(wrapText('one two three four', 10, 40)).toEqual(['one two', 'three', 'four']);
    expect(wrapText('a\nb', 10, 400)).toEqual(['a', 'b']);
  });
  it('writes a valid file: every object where the index says, escaped text', () => {
    const file = renderPdf(
      [
        [
          { kind: 'rect', x: 0, y: 0, w: A4.width, h: 6, fill: [14, 143, 98] },
          { kind: 'line', x1: 10, y1: 20, x2: 100, y2: 20 },
          { kind: 'text', x: 50, y: 50, text: 'Receipt (copy) \\ ₦5', bold: true, align: 'right' },
          { kind: 'text', x: 50, y: 70, text: 'centred', align: 'center' },
        ],
        [{ kind: 'text', x: 50, y: 50, text: 'page 2' }],
      ],
      { title: 'Test', author: 'PennyVault' },
    );
    const s = file.toString('latin1');
    expect(s.startsWith('%PDF-1.4')).toBe(true);
    expect(s.trimEnd().endsWith('%%EOF')).toBe(true);
    expect(s).toContain('(Receipt \\(copy\\) \\\\ NGN 5) Tj');
    expect(s).toContain('/Count 2');
    const xref = Number(/startxref\n(\d+)/.exec(s)![1]);
    expect(s.slice(xref, xref + 4)).toBe('xref');
    const offsets = [...s.slice(xref).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
    offsets.forEach((o, i) => expect(s.slice(o, o + `${i + 1} 0 obj`.length)).toBe(`${i + 1} 0 obj`));
    for (const m of s.matchAll(/<< \/Length (\d+) >>\nstream\n/g)) {
      const start = m.index! + m[0].length;
      expect(s.slice(start + Number(m[1]), start + Number(m[1]) + 10)).toBe('\nendstream');
    }
  });
  it('an empty document still has one page', () => {
    expect(renderPdf([]).toString('latin1')).toContain('/Count 1');
  });
});
```
