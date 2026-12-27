# backend/src/routes/merchant/customers.ts

Copy this file to `project/backend/src/routes/merchant/customers.ts`. 67 lines. Generated from the real code: do not edit here.

```ts
import { Router } from 'express';
import { z } from 'zod';
import { can, merchantCtx, scope } from '../../middleware/auth';
import { badRequest, notFound } from '../../lib/errors';
import { formatDay, parseDay, today } from '../../lib/dates';
import { customerDetail, listCustomers, listPayments, paymentsCsv, PAYMENT_FILTERS, type PaymentFilter } from '../../services/merchant-data';

/**
 * Customers and payments in the merchant dashboard (scoped to the store and mode).
 *
 *   GET /v1/merchant/customers?q=&page=        people with at least one plan at this store
 *   GET /v1/merchant/customers/:id             their plans and payments at this store only
 *   GET /v1/merchant/transactions?status=paid|refunded|failed|all&from=&to=&page=
 *   GET /v1/merchant/transactions?format=csv   the same filter as a spreadsheet (max 10,000 rows)
 */
export const merchantCustomersRouter = Router();
const r = merchantCustomersRouter;

const page = z.coerce.number().int().min(1).max(10_000).default(1);

r.get('/customers', can('read'), async (req, res) => {
  const q = z.object({ q: z.string().trim().max(100).optional(), page }).parse(req.query);
  res.json(await listCustomers(scope(req), q));
});

r.get('/customers/:id', can('read'), async (req, res) => {
  const d = await customerDetail(scope(req), req.params.id);
  if (!d) throw notFound('Customer');
  res.json(d);
});

const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD')
  .transform((v, ctx) => {
    try {
      return parseDay(v);
    } catch {
      ctx.addIssue({ code: 'custom', message: 'Not a real date' });
      return z.NEVER;
    }
  });

const paymentsQuery = z.object({
  status: z.enum(Object.keys(PAYMENT_FILTERS) as [PaymentFilter, ...PaymentFilter[]]).default('paid'),
  from: day.optional(),
  to: day.optional(),
  page,
  format: z.enum(['json', 'csv']).default('json'),
});

r.get('/transactions', can('read'), async (req, res) => {
  const q = paymentsQuery.parse(req.query);
  if (q.from && q.to && q.from > q.to) throw badRequest('bad_range', 'The start date is after the end date.');
  const s = scope(req);
  const opts = { filter: q.status, from: q.from, to: q.to, page: q.page };
  if (q.format === 'csv') {
    const csv = await paymentsCsv(s, merchantCtx(req).merchant.currency, opts);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="pennyvault-payments-${s.mode.toLowerCase()}-${formatDay(today())}.csv"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(`\uFEFF${csv}`); // BOM: Excel then reads ₦ and accents correctly
    return;
  }
  res.json(await listPayments(s, opts));
});
```
