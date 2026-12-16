import { Router } from 'express';
import { z } from 'zod';
import { can, merchantCtx, scope } from '../../middleware/auth';
import { badRequest, notFound } from '../../lib/errors';
import { minorUnits } from '../../lib/validate';
import { badges, listPlans, overview, planDetail, PLAN_FILTERS, type PlanFilter } from '../../services/merchant-data';
import { cancelPlan, releaseItem, remindPlan, saveNotes } from '../../services/plan-actions';
import { recordOfflinePayment, voidOfflinePayment } from '../../services/offline-payments';
import { OFFLINE_METHODS } from '../../services/offline-rules';
import { resumeCharges, sendToCollections, stopCharges, writeOffPlan } from '../../services/plan-defaults';
import { parseDay } from '../../lib/dates';

/**
 * Installment plans in the merchant dashboard. Everything is scoped to the signed-in store and the
 * mode the dashboard is looking at (X-PV-Mode, default test).
 *
 *   GET  /v1/merchant/overview                 numbers, upcoming payments, recent activity
 *   GET  /v1/merchant/badges                   { activePlans, needsReview } for the sidebar
 *   GET  /v1/merchant/plans?status=&q=&page=   list (25 a page) + counts per status
 *   GET  /v1/merchant/plans/:id                plan, customer, card, schedule, payments, activity
 *   POST /v1/merchant/plans/:id/remind         email the customer about the next payment (once a day)
 *   POST /v1/merchant/plans/:id/release        the item was handed over
 *   POST /v1/merchant/plans/:id/notes          { notes } private notes for the store's team
 *   POST /v1/merchant/plans/:id/cancel         { refundKobo, reason } stop the plan, refund if asked
 *   POST /v1/merchant/plans/:id/payments/offline     { sequence, method, paidOn, reference?, note? }
 *        the buyer paid the store directly (cash, transfer, POS): mark that installment paid
 *   POST /v1/merchant/plans/:id/payments/:txnId/void { reason } undo a payment recorded by mistake
 *   POST /v1/merchant/plans/:id/charges/stop    { note? }   no more automatic charges
 *   POST /v1/merchant/plans/:id/charges/resume             automatic charges again
 *   POST /v1/merchant/plans/:id/collections     { note? }   defaulted: send to the collections partner
 *   POST /v1/merchant/plans/:id/write-off       { reason }  defaulted: close it, the rest is a loss
 */
export const merchantPlansRouter = Router();
const r = merchantPlansRouter;

const actor = (req: Parameters<typeof merchantCtx>[0]) => ({ userId: merchantCtx(req).user.id, ip: req.ip });

r.get('/overview', can('read'), async (req, res) => {
  res.json(await overview(scope(req), merchantCtx(req).merchant.currency));
});

r.get('/badges', can('read'), async (req, res) => {
  res.json(await badges(scope(req)));
});

const listQuery = z.object({
  status: z.enum(Object.keys(PLAN_FILTERS) as [PlanFilter, ...PlanFilter[]]).default('all'),
  q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});

r.get('/plans', can('read'), async (req, res) => {
  const q = listQuery.parse(req.query);
  res.json(await listPlans(scope(req), { filter: q.status, q: q.q, page: q.page }));
});

r.get('/plans/:id', can('read'), async (req, res) => {
  const d = await planDetail(scope(req), req.params.id, merchantCtx(req).merchant.currency);
  if (!d) throw notFound('Plan');
  res.json(d);
});

r.post('/plans/:id/remind', can('plans_write'), async (req, res) => {
  res.json(await remindPlan(scope(req), req.params.id, actor(req)));
});

r.post('/plans/:id/release', can('plans_write'), async (req, res) => {
  res.json(await releaseItem(scope(req), req.params.id, actor(req)));
});

const notesBody = z.object({ notes: z.string().max(2000, 'Keep notes under 2,000 characters') });

r.post('/plans/:id/notes', can('plans_write'), async (req, res) => {
  const { notes } = notesBody.parse(req.body);
  res.json(await saveNotes(scope(req), req.params.id, notes, actor(req)));
});

const cancelBody = z.object({
  refundKobo: minorUnits.default('0'),
  reason: z.string().trim().min(3, 'Tell the customer why (at least 3 characters)').max(300),
});

r.post('/plans/:id/cancel', can('plans_cancel'), async (req, res) => {
  const body = cancelBody.parse(req.body);
  res.json(await cancelPlan(scope(req), req.params.id, body, actor(req)));
});

const offlineBody = z.object({
  sequence: z.coerce.number().int().min(1).max(60),
  method: z.enum(OFFLINE_METHODS, { message: 'Choose how the customer paid' }),
  paidOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter the date the customer paid'),
  reference: z.string().trim().max(100).optional(),
  note: z.string().trim().max(500).optional(),
});

r.post('/plans/:id/payments/offline', can('finance'), async (req, res) => {
  const body = offlineBody.parse(req.body);
  let paidOn: Date;
  try {
    paidOn = parseDay(body.paidOn);
  } catch {
    throw badRequest('bad_date', 'Enter a real date.');
  }
  res.json(await recordOfflinePayment(scope(req), req.params.id, { ...body, paidOn, reference: body.reference || undefined, note: body.note || undefined }, actor(req)));
});

const voidBody = z.object({ reason: z.string().trim().min(3, 'Say why (at least 3 characters)').max(300) });

r.post('/plans/:id/payments/:txnId/void', can('finance'), async (req, res) => {
  const { reason } = voidBody.parse(req.body);
  res.json(await voidOfflinePayment(scope(req), req.params.id, req.params.txnId, reason, actor(req)));
});

// ---------------------------------------------------------------- defaulted plans (plan-defaults.ts)

const defaultActor = (req: Parameters<typeof merchantCtx>[0]) => ({ type: 'MERCHANT_USER' as const, id: merchantCtx(req).user.id, ip: req.ip });
const optionalNote = z.object({ note: z.string().trim().max(500).optional() });
const writeOffBody = z.object({ reason: z.string().trim().min(3, 'Say why (at least 3 characters)').max(300) });

/** No more automatic charges on this plan (any open plan). */
r.post('/plans/:id/charges/stop', can('plans_cancel'), async (req, res) => {
  const { note } = optionalNote.parse(req.body ?? {});
  res.json(await stopCharges(scope(req), req.params.id, defaultActor(req), note || undefined));
});

/** Automatic charges again, from the next due date. */
r.post('/plans/:id/charges/resume', can('plans_cancel'), async (req, res) => {
  res.json(await resumeCharges(scope(req), req.params.id, defaultActor(req)));
});

/** A defaulted plan: send it to the store's collections partner. */
r.post('/plans/:id/collections', can('plans_cancel'), async (req, res) => {
  const { note } = optionalNote.parse(req.body ?? {});
  res.json(await sendToCollections(scope(req), req.params.id, defaultActor(req), note || undefined));
});

/** A defaulted plan: close it, writing off what is unpaid. */
r.post('/plans/:id/write-off', can('plans_cancel'), async (req, res) => {
  const { reason } = writeOffBody.parse(req.body);
  res.json(await writeOffPlan(scope(req), req.params.id, defaultActor(req), reason));
});
