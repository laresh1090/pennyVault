/*
 * Plan options for one catalog item. A merchant can give an item its own plan lengths, rate
 * per length, or minimum first payment (a generator on 12 months, phones on 3 only). Anything
 * not set falls back to the store's rules. Pure.
 */

import { z } from 'zod';
import type { QuoteRules } from './quote';

export interface PlanOptions {
  /** plan lengths offered for this item (replaces the store's list) */
  tenures?: number[];
  /** rate per plan length, e.g. {"12": 1500}; lengths not listed use the store's rate */
  markupBpsByTenure?: Record<string, number>;
  /** first payment at least this % of the total (replaces the store's value) */
  minFirstPaymentBps?: number;
}

export const planOptionsSchema = z
  .object({
    tenures: z
      .array(z.number().int().min(2).max(24))
      .min(1, 'Pick at least one plan length')
      .max(12)
      .transform((t) => [...new Set(t)].sort((a, b) => a - b))
      .optional(),
    markupBpsByTenure: z.record(z.string().regex(/^\d{1,2}$/), z.number().int().min(0).max(5_000)).optional(),
    minFirstPaymentBps: z.number().int().min(0).max(9_000).optional(),
  })
  .strict();

/** Parse stored options; anything malformed is ignored (the store's rules apply). */
export function readPlanOptions(value: unknown): PlanOptions | null {
  if (value == null) return null;
  const parsed = planOptionsSchema.safeParse(value);
  if (!parsed.success) return null;
  const o = parsed.data;
  return o.tenures || o.markupBpsByTenure || o.minFirstPaymentBps !== undefined ? o : null;
}

function markupMap(value: unknown): Record<string, number> {
  return value && typeof value === 'object' && !Array.isArray(value) ? { ...(value as Record<string, number>) } : {};
}

/** The store's rules with this item's options laid on top. */
export function rulesForItem<R extends QuoteRules>(rules: R, options: unknown): R {
  const o = readPlanOptions(options);
  if (!o) return rules;
  return {
    ...rules,
    allowedTenures: o.tenures ?? rules.allowedTenures,
    markupBpsByTenure: { ...markupMap(rules.markupBpsByTenure), ...(o.markupBpsByTenure ?? {}) },
    minFirstPaymentBps: o.minFirstPaymentBps ?? rules.minFirstPaymentBps,
  };
}
