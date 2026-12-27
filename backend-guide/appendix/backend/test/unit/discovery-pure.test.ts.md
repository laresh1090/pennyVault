# backend/test/unit/discovery-pure.test.ts

Copy this file to `project/backend/test/unit/discovery-pure.test.ts`. 90 lines. Generated from the real code: do not edit here.

```ts
import { describe, expect, it } from 'vitest';
import { normalizePageUrl } from '../../src/lib/page-url';
import { isPrivateAddress, onAllowedSite } from '../../src/lib/safe-fetch';
import { readPlanOptions, rulesForItem } from '../../src/services/plan-options';
import { formatBps, formatLongDate, formatMoney, listDays } from '../../src/lib/format';

describe('normalizePageUrl', () => {
  it('drops the hash, tracking and variant parameters and sorts the rest', () => {
    expect(normalizePageUrl('https://Shop.com/products/chair?variant=222&utm_source=ig&b=2&fbclid=x&a=1#reviews')).toEqual({
      url: 'https://shop.com/products/chair?a=1&b=2',
      variantRef: '222',
    });
    expect(normalizePageUrl('https://shop.com/p/x?attribute_pa_size=xl')).toEqual({ url: 'https://shop.com/p/x', variantRef: null });
  });
  it('refuses non-web and credential URLs', () => {
    expect(normalizePageUrl('ftp://shop.com/x')).toBeNull();
    expect(normalizePageUrl('https://user:pw@shop.com/x')).toBeNull();
    expect(normalizePageUrl('not a url')).toBeNull();
    expect(normalizePageUrl(`https://shop.com/${'a'.repeat(1200)}`)).toBeNull();
  });
});

describe('isPrivateAddress', () => {
  it.each(['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', '::', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '::ffff:a9fe:a9fe', '64:ff9b::10.0.0.1', 'nonsense'])(
    '%s is private',
    (ip) => expect(isPrivateAddress(ip)).toBe(true),
  );
  it.each(['8.8.8.8', '102.89.0.1', '172.32.0.1', '2606:4700::1111', '::ffff:8.8.8.8'])('%s is public', (ip) => expect(isPrivateAddress(ip)).toBe(false));
});

describe('onAllowedSite', () => {
  const allowed = ['https://shop.com', 'http://localhost:5500'];
  it('matches with or without www, same scheme and port', () => {
    expect(onAllowedSite('https://shop.com/products/x', allowed)).toBe(true);
    expect(onAllowedSite('https://www.shop.com/x', allowed)).toBe(true);
    expect(onAllowedSite('http://shop.com/x', allowed)).toBe(false);
    expect(onAllowedSite('https://shop.com:8443/x', allowed)).toBe(false);
    expect(onAllowedSite('https://evilshop.com/x', allowed)).toBe(false);
    expect(onAllowedSite('https://shop.com.evil.io/x', allowed)).toBe(false);
    expect(onAllowedSite('http://localhost:5500/p', allowed)).toBe(true);
    expect(onAllowedSite('http://localhost:5501/p', allowed)).toBe(false);
    expect(onAllowedSite('javascript:alert(1)', allowed)).toBe(false);
    expect(onAllowedSite('garbage', allowed)).toBe(false);
    expect(onAllowedSite('https://shop.com', ['not-a-url'])).toBe(false);
  });
});

describe('plan options per item', () => {
  const rules = {
    allowedTenures: [3, 6],
    markupBpsByTenure: { '3': 500, '6': 1000 },
    minFirstPaymentBps: 0,
    minPriceKobo: 0n,
    maxPriceKobo: null,
    feePaidBy: 'MERCHANT' as const,
  };
  it('keeps the store rules when the item has none', () => {
    expect(rulesForItem(rules, null)).toBe(rules);
    expect(rulesForItem(rules, { junk: true })).toBe(rules);
    expect(rulesForItem(rules, {})).toBe(rules);
  });
  it('lays item options over the store rules', () => {
    const r = rulesForItem(rules, { tenures: [12, 3, 12], markupBpsByTenure: { '12': 1500 }, minFirstPaymentBps: 2000 });
    expect(r.allowedTenures).toEqual([3, 12]);
    expect(r.markupBpsByTenure).toEqual({ '3': 500, '6': 1000, '12': 1500 });
    expect(r.minFirstPaymentBps).toBe(2000);
    expect(rulesForItem({ ...rules, markupBpsByTenure: null }, { minFirstPaymentBps: 100 }).markupBpsByTenure).toEqual({});
  });
  it('ignores malformed stored options', () => {
    expect(readPlanOptions({ tenures: [1] })).toBeNull();
    expect(readPlanOptions({ tenures: [3], extra: 1 })).toBeNull();
    expect(readPlanOptions({ minFirstPaymentBps: 0 })).toEqual({ minFirstPaymentBps: 0 });
  });
});

describe('format', () => {
  it('formats money, percentages, dates and day lists', () => {
    expect(formatMoney(125000050n, 'NGN')).toBe('₦1,250,000.50');
    expect(formatMoney(100000n, 'GHS')).toBe('GH₵1,000');
    expect(formatMoney(-500n, 'XYZ')).toBe('-XYZ 5');
    expect(formatBps(250)).toBe('2.5%');
    expect(formatBps(1000)).toBe('10%');
    expect(formatLongDate('2027-02-28')).toBe('28 February 2027');
    expect(listDays([1, 3])).toBe('3 days and 1 day');
    expect(listDays([7, 3, 1])).toBe('7 days, 3 days and 1 day');
    expect(listDays([2])).toBe('2 days');
    expect(listDays([])).toBe('');
  });
});
```
