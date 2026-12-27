# backend/src/services/billing.ts

Copy this file to `project/backend/src/services/billing.ts`. 469 lines. Generated from the real code: do not edit here.

```ts
import type { Merchant, Mode, Prisma, Subscription, SubscriptionInvoice } from '@prisma/client';
import { config, isProd } from '../config';
import { db } from '../db';
import { logger } from '../logger';
import { audit } from '../lib/audit';
import { decrypt, encrypt, randomString } from '../lib/crypto';
import { addDays, addMonthsClamped, formatDay, today } from '../lib/dates';
import { AppError, badRequest, conflict, notFound } from '../lib/errors';
import { formatLongDate, formatMoney } from '../lib/format';
import { paystack, type Verified } from '../lib/paystack';
import { notify } from './notifications';
import { CARD_CHECK_KOBO } from './portal-rules';
import { affiliatesPricing, type AffiliatesPricing } from './platform-settings';
import { billingStep, pausesOn, priceFor, salesPaused, type SubState } from './billing-rules';

/*
 * PennyVault's own billing for Affiliates (A6). Staff choose Free or Subscription in the console
 * (PlatformSetting affiliates.pricing). This is PennyVault's revenue, so every charge goes to
 * PENNYVAULT's Paystack account (no store subaccount), in the store's currency.
 *
 *   Who is billed   a store that uses Affiliates for real money: Affiliates on and set up, live
 *                   enabled, not suspended, and its currency has a price. Sandbox-only stores
 *                   aren't billed. Each gets a trial first, also stores already using it when
 *                   staff turn Subscription on (never an instant charge).
 *   Cards           "Add card" during a trial (or to change it) is a small card check, refunded at
 *                   once. "Pay now" when past due pays a month on Paystack's page and saves the card.
 *   The daily job   `billing.daily`: starts missing trials, reminds, charges saved cards, marks
 *                   failures PAST_DUE, and tells stores when their sales pause (billing-rules.ts).
 *   Confirming      a payment counts only when Paystack's verify says so (the same rule as
 *                   payments.ts). References start "pvsub_"; the Paystack webhook and the store
 *                   coming back from Paystack's page both lead to settleInvoice.
 *   Paused          past due longer than the grace days: live sales aren't credited (referrals.ts),
 *                   clicks still count, test mode keeps working. Paying lifts it at once.
 */

export const PRODUCT = 'affiliates';
const DAY_MS = 86_400_000;

/** Which Paystack mode PennyVault's own billing uses: live money in production, test elsewhere. */
export const billingMode = (): Mode => (isProd ? 'LIVE' : 'TEST');

export const invoiceReference = () => `pvsub_${Date.now().toString(36)}_${randomString(14).toLowerCase()}`;
const billingLink = (reference?: string) => `${config.MERCHANT_APP_URL}/dashboard/settings${reference ? `?billing=${encodeURIComponent(reference)}` : ''}#billing`;
const longDay = (d: Date) => formatLongDate(formatDay(d));

/** Does this store use Affiliates for real money (so it is billed when Subscription is on)? */
export const billable = (m: Pick<Merchant, 'enabledProducts' | 'setupDone' | 'liveEnabled' | 'status'>): boolean =>
  m.enabledProducts.includes(PRODUCT) && m.setupDone.includes(PRODUCT) && m.liveEnabled && m.status !== 'SUSPENDED';

const stateOf = (s: Subscription): SubState => ({ status: s.status, trialEndsAt: s.trialEndsAt, currentPeriodEnd: s.currentPeriodEnd, pastDueSince: s.pastDueSince, hasCard: Boolean(s.authorizationEnc) });

async function tell(m: Pick<Merchant, 'id' | 'email'>, sub: Subscription, template: Parameters<typeof notify>[0]['template'], data: Record<string, string>, dedupe: string) {
  await notify({ mode: billingMode(), channel: 'EMAIL', to: sub.billingEmail ?? m.email, template, data: { link: billingLink(), ...data }, dedupeKey: `billing:${sub.id}:${dedupe}` });
}

// ---------------------------------------------------------------- making sure a store has its subscription

/**
 * Make (or restart) the store's subscription when it should be billed. Does nothing while
 * Affiliates is free. A store whose currency has no price is CANCELLED (not billed).
 */
export async function syncSubscription(m: Merchant, pricing: AffiliatesPricing, now = new Date()): Promise<Subscription | null> {
  const sub = await db.subscription.findUnique({ where: { merchantId_product: { merchantId: m.id, product: PRODUCT } } });
  if (pricing.mode !== 'SUBSCRIPTION') return sub;
  const price = priceFor(pricing, m.currency);
  if (!price) {
    if (sub && sub.status !== 'CANCELLED') return db.subscription.update({ where: { id: sub.id }, data: { status: 'CANCELLED', cancelledAt: now, pastDueSince: null } });
    return sub;
  }
  if (!billable(m)) return sub;
  if (sub && sub.status !== 'CANCELLED') return sub;

  const trialEndsAt = addDays(today(now), pricing.trialDays);
  const data = { status: 'TRIALING' as const, currency: m.currency, amountKobo: price, trialEndsAt, currentPeriodEnd: null, pastDueSince: null, cancelledAt: null, billingEmail: sub?.billingEmail ?? m.email };
  const row = sub
    ? await db.subscription.update({ where: { id: sub.id }, data })
    : await db.subscription.create({ data: { merchantId: m.id, product: PRODUCT, ...data } }).catch(async (e: unknown) => {
        // two requests at once: the other one made it
        const again = await db.subscription.findUnique({ where: { merchantId_product: { merchantId: m.id, product: PRODUCT } } });
        if (again) return again;
        throw e;
      });
  await audit({ actorType: 'SYSTEM', merchantId: m.id, action: 'billing.trial_started', targetType: 'Subscription', targetId: row.id, after: { trialEndsAt: formatDay(trialEndsAt), price: price.toString(), currency: m.currency } });
  await tell(m, row, 'merchant_billing_trial_started', { days: String(pricing.trialDays), ends: longDay(trialEndsAt), price: formatMoney(price, m.currency) }, `trial:${formatDay(trialEndsAt)}`);
  return row;
}

/**
 * Staff turned Subscription on (from Free): nobody is charged straight away. Every subscription
 * not inside a month already paid for starts a fresh trial (its saved card is kept), then every
 * store that should be billed gets one.
 */
export async function pricingTurnedOn(pricing: AffiliatesPricing, now = new Date()): Promise<{ trials: number }> {
  const day = today(now);
  const trialEndsAt = addDays(day, pricing.trialDays);
  const reset = await db.subscription.updateMany({
    where: { product: PRODUCT, status: { in: ['TRIALING', 'PAST_DUE', 'ACTIVE'] }, OR: [{ status: { not: 'ACTIVE' } }, { currentPeriodEnd: null }, { currentPeriodEnd: { lte: day } }] },
    data: { status: 'TRIALING', trialEndsAt, pastDueSince: null },
  });
  const before = await db.subscription.count({ where: { product: PRODUCT, status: { not: 'CANCELLED' } } });
  await syncAll(pricing, now);
  const after = await db.subscription.count({ where: { product: PRODUCT, status: { not: 'CANCELLED' } } });
  return { trials: reset.count + Math.max(0, after - before) };
}

async function syncAll(pricing: AffiliatesPricing, now: Date) {
  const stores = await db.merchant.findMany({ where: { enabledProducts: { has: PRODUCT }, setupDone: { has: PRODUCT } } });
  for (const m of stores) {
    try {
      await syncSubscription(m, pricing, now);
    } catch (err) {
      logger.error({ err, merchantId: m.id }, 'billing: subscription not synced');
    }
  }
}

// ---------------------------------------------------------------- the daily job

export async function runBillingDay(now = new Date()): Promise<{ charged: number; pastDue: number; paused: number }> {
  const pricing = await affiliatesPricing();
  const out = { charged: 0, pastDue: 0, paused: 0 };
  if (pricing.mode !== 'SUBSCRIPTION') return out;
  await syncAll(pricing, now);

  const day = today(now);
  const subs = await db.subscription.findMany({ where: { product: PRODUCT, status: { in: ['TRIALING', 'ACTIVE', 'PAST_DUE'] } }, include: { merchant: true } });
  for (const sub of subs) {
    try {
      if (sub.merchant.status === 'SUSPENDED') continue;
      // a charge Paystack hasn't answered yet: ask first, never charge on top of it
      const open = await db.subscriptionInvoice.findFirst({ where: { subscriptionId: sub.id, status: 'PENDING' }, orderBy: { createdAt: 'desc' } });
      if (open) {
        await checkInvoice(open, day);
        continue;
      }
      const triedToday = Boolean(await db.subscriptionInvoice.findFirst({ where: { subscriptionId: sub.id, auto: true, createdAt: { gte: new Date(day.getTime() - 3_600_000) } }, select: { id: true } }));
      const step = billingStep(stateOf(sub), day, pricing.graceDays, triedToday);
      if (step.do === 'remind_trial') {
        await tell(sub.merchant, sub, 'merchant_billing_trial_ending', { ends: longDay(sub.trialEndsAt as Date), price: formatMoney(priceFor(pricing, sub.currency) ?? sub.amountKobo, sub.currency) }, `trial-ending:${formatDay(sub.trialEndsAt as Date)}`);
      } else if (step.do === 'past_due') {
        await markPastDue(sub, step.since, 'Your free trial ended and there is no card to charge.', pricing);
        out.pastDue++;
      } else if (step.do === 'charge' || step.do === 'retry') {
        const price = priceFor(pricing, sub.currency);
        if (!price) {
          await syncSubscription(sub.merchant, pricing, now); // the currency became free
          continue;
        }
        const inv = await chargeSavedCard(sub, step.from, price, day);
        if (inv?.status === 'PAID') out.charged++;
      } else if (step.do === 'paused') {
        const since = sub.pastDueSince as Date;
        await tell(sub.merchant, sub, 'merchant_billing_paused', { price: formatMoney(priceFor(pricing, sub.currency) ?? sub.amountKobo, sub.currency) }, `paused:${formatDay(since)}`);
        out.paused++;
      }
    } catch (err) {
      logger.error({ err, subscriptionId: sub.id }, 'billing: subscription not processed');
    }
  }
  return out;
}

async function markPastDue(sub: Subscription & { merchant: Merchant }, since: Date, reason: string, pricing: AffiliatesPricing) {
  const updated = await db.subscription.updateMany({ where: { id: sub.id, status: { not: 'PAST_DUE' } }, data: { status: 'PAST_DUE', pastDueSince: since } });
  if (!updated.count) return;
  const until = addDays(since, pricing.graceDays);
  await audit({ actorType: 'SYSTEM', merchantId: sub.merchantId, action: 'billing.past_due', targetType: 'Subscription', targetId: sub.id, after: { since: formatDay(since), reason } });
  await tell(sub.merchant, sub, 'merchant_billing_failed', { reason, until: longDay(until), price: formatMoney(priceFor(pricing, sub.currency) ?? sub.amountKobo, sub.currency) }, `past-due:${formatDay(since)}`);
}

/** Charge the saved card for the month starting `from`. Returns the invoice as it ended up. */
async function chargeSavedCard(sub: Subscription, from: Date, price: bigint, day: Date): Promise<SubscriptionInvoice | null> {
  if (!sub.authorizationEnc) return null;
  const inv = await db.subscriptionInvoice.create({
    data: { subscriptionId: sub.id, kind: 'PERIOD', auto: true, amountKobo: price, currency: sub.currency, periodStart: from, periodEnd: addMonthsClamped(from, 1), reference: invoiceReference(), attempts: 1 },
  });
  try {
    await paystack.chargeAuthorization(
      { mode: billingMode(), currency: sub.currency },
      { authorization_code: decrypt(sub.authorizationEnc), email: sub.billingEmail ?? 'billing@pennyvault.com', amount: price, currency: sub.currency, reference: inv.reference, subaccount: null, transaction_charge: 0n, metadata: { subscriptionId: sub.id, product: PRODUCT, kind: 'subscription' } },
    );
  } catch (err) {
    // Couldn't reach Paystack: the charge may or may not exist. Leave it PENDING; the next run asks.
    if (err instanceof AppError && err.code === 'paystack_unreachable') return inv;
    logger.warn({ err, reference: inv.reference }, 'billing: saved card charge refused');
  }
  return checkInvoice(inv, day);
}

// ---------------------------------------------------------------- settling a payment

/** Ask Paystack about an invoice and apply the answer. `day`: today (the billing job passes its own). */
export async function checkInvoice(inv: SubscriptionInvoice, day = today()): Promise<SubscriptionInvoice> {
  if (inv.status !== 'PENDING') return inv;
  let v: Verified;
  try {
    v = await paystack.verify({ mode: billingMode(), currency: inv.currency }, inv.reference);
  } catch (err) {
    // Paystack doesn't know the reference: after an hour it never got there.
    if (err instanceof AppError && err.code === 'paystack_error' && Date.now() - inv.createdAt.getTime() > 3_600_000) return failInvoice(inv, 'The charge never reached Paystack.', day);
    throw err;
  }
  return settleInvoice(inv, v, day);
}

async function failInvoice(inv: SubscriptionInvoice, reason: string, day: Date, raw?: Verified): Promise<SubscriptionInvoice> {
  const done = await db.subscriptionInvoice.updateMany({ where: { id: inv.id, status: 'PENDING' }, data: { status: 'FAILED', failureReason: reason.slice(0, 500) } });
  const fresh = await db.subscriptionInvoice.findUniqueOrThrow({ where: { id: inv.id } });
  if (!done.count) return fresh;
  if (raw) logger.info({ reference: inv.reference, status: raw.status }, 'billing: charge failed');
  // An automatic monthly charge failed: the store is past due from today.
  if (inv.kind === 'PERIOD' && inv.auto) {
    const sub = await db.subscription.findUniqueOrThrow({ where: { id: inv.subscriptionId }, include: { merchant: true } });
    if (sub.status !== 'CANCELLED') await markPastDue(sub, day, `We couldn't charge your card: ${reason}`, await affiliatesPricing());
  }
  return fresh;
}

/** Apply Paystack's verify answer to an invoice. Safe to run many times. */
export async function settleInvoice(inv: SubscriptionInvoice, v: Verified, day = today()): Promise<SubscriptionInvoice> {
  if (inv.status !== 'PENDING') return inv;
  if (v.status === 'failed') return failInvoice(inv, v.gateway_response || 'The card was declined.', day, v);
  if (v.status !== 'success') {
    // abandoned on Paystack's page, or still going: the page's invoice is closed after a day
    if (!inv.auto && Date.now() - inv.createdAt.getTime() > DAY_MS) return failInvoice(inv, 'Not paid on Paystack.', day);
    return inv;
  }
  const problems: string[] = [];
  if (BigInt(v.amount) !== inv.amountKobo) problems.push(`amount ${v.amount} instead of ${inv.amountKobo}`);
  if (v.currency.toUpperCase() !== inv.currency) problems.push(`currency ${v.currency} instead of ${inv.currency}`);
  if (v.subaccount?.subaccount_code) problems.push('paid to a store subaccount');
  if (problems.length) {
    logger.error({ reference: inv.reference, problems }, 'billing: payment does not match the invoice');
    await audit({ actorType: 'SYSTEM', action: 'billing.mismatch', targetType: 'SubscriptionInvoice', targetId: inv.id, after: { problems } });
    return failInvoice(inv, `The payment didn't match (${problems.join('; ')}). PennyVault will look at it.`, day);
  }

  const auth = v.authorization?.reusable && v.authorization.authorization_code ? v.authorization : null;
  const paidAt = v.paid_at ? new Date(v.paid_at) : new Date();
  const result = await db.$transaction(async (tx) => {
    const marked = await tx.subscriptionInvoice.updateMany({ where: { id: inv.id, status: 'PENDING' }, data: { status: 'PAID', paidAt, failureReason: null } });
    if (!marked.count) return null;
    const sub = await tx.subscription.findUniqueOrThrow({ where: { id: inv.subscriptionId } });
    const card = auth ? { authorizationEnc: encrypt(auth.authorization_code), cardLast4: auth.last4, cardBrand: auth.card_type?.trim() || 'card' } : {};
    if (inv.kind === 'PERIOD') {
      const end = sub.currentPeriodEnd && sub.status === 'ACTIVE' && sub.currentPeriodEnd > inv.periodEnd ? sub.currentPeriodEnd : inv.periodEnd;
      await tx.subscription.update({ where: { id: sub.id }, data: { ...card, status: 'ACTIVE', currentPeriodEnd: end, pastDueSince: null, amountKobo: inv.amountKobo, cancelledAt: null } });
    } else if (auth) {
      await tx.subscription.update({ where: { id: sub.id }, data: card });
    }
    return sub;
  });
  const fresh = await db.subscriptionInvoice.findUniqueOrThrow({ where: { id: inv.id } });
  if (!result) return fresh;
  const sub = await db.subscription.findUniqueOrThrow({ where: { id: inv.subscriptionId }, include: { merchant: true } });
  await audit({ actorType: 'SYSTEM', merchantId: sub.merchantId, action: inv.kind === 'PERIOD' ? 'billing.paid' : 'billing.card_saved', targetType: 'SubscriptionInvoice', targetId: inv.id, after: { amount: inv.amountKobo.toString(), currency: inv.currency, card: auth ? `${sub.cardBrand} ${auth.last4}` : null, reference: v.reference } });

  if (inv.kind === 'CARD') return refundCardCheck(fresh);
  await tell(sub.merchant, sub, 'merchant_billing_receipt', {
    amount: formatMoney(inv.amountKobo, inv.currency),
    from: longDay(inv.periodStart),
    to: longDay(addDays(inv.periodEnd, -1)),
    card: sub.cardLast4 ? `${sub.cardBrand ?? 'card'} ending ${sub.cardLast4}` : 'your card',
    reference: inv.reference,
    paidOn: longDay(today(paidAt)),
  }, `receipt:${inv.id}`);
  return fresh;
}

/** The card check is PennyVault's own money: give it back straight away. */
async function refundCardCheck(inv: SubscriptionInvoice): Promise<SubscriptionInvoice> {
  try {
    await paystack.refund({ mode: billingMode(), currency: inv.currency }, { transaction: inv.reference, amount: inv.amountKobo, merchant_note: 'Card check for the Affiliates subscription (PennyVault)', customer_note: 'Card check refunded' });
    return db.subscriptionInvoice.update({ where: { id: inv.id }, data: { refundedAt: new Date() } });
  } catch (err) {
    logger.error({ err, reference: inv.reference }, 'billing: card check could not be refunded');
    return db.subscriptionInvoice.update({ where: { id: inv.id }, data: { failureReason: 'The card check could not be refunded automatically. Refund it by hand in Paystack.' } });
  }
}

/** Paystack webhook (charge.success / charge.failed) for a "pvsub_" reference. */
export async function settleByReference(mode: Mode, reference: string): Promise<'unknown' | 'pending' | 'done'> {
  if (mode !== billingMode()) return 'unknown';
  const inv = await db.subscriptionInvoice.findUnique({ where: { reference } });
  if (!inv) return 'unknown';
  const after = await checkInvoice(inv);
  return after.status === 'PENDING' ? 'pending' : 'done';
}

// ---------------------------------------------------------------- the store

async function storeSubscription(m: Merchant): Promise<{ pricing: AffiliatesPricing; sub: Subscription | null }> {
  const pricing = await affiliatesPricing();
  return { pricing, sub: await syncSubscription(m, pricing) };
}

const invoiceView = (i: SubscriptionInvoice) => ({
  id: i.id,
  kind: i.kind.toLowerCase(),
  status: i.kind === 'CARD' && i.status === 'PAID' ? (i.refundedAt ? 'refunded' : 'paid') : i.status.toLowerCase(),
  amountKobo: i.amountKobo.toString(),
  currency: i.currency,
  periodStart: i.kind === 'PERIOD' ? formatDay(i.periodStart) : null,
  periodEnd: i.kind === 'PERIOD' ? formatDay(addDays(i.periodEnd, -1)) : null,
  paidAt: i.paidAt,
  failureReason: i.failureReason,
  reference: i.reference,
  createdAt: i.createdAt,
});

/** What the store's Billing tab shows. */
export async function billingView(m: Merchant) {
  const { pricing, sub } = await storeSubscription(m);
  const price = priceFor(pricing, m.currency);
  const day = today();
  const invoices = sub ? await db.subscriptionInvoice.findMany({ where: { subscriptionId: sub.id, status: { not: 'PENDING' } }, orderBy: { createdAt: 'desc' }, take: 24 }) : [];
  const live = sub && sub.status !== 'CANCELLED' && pricing.mode === 'SUBSCRIPTION';
  return {
    pricing: { mode: pricing.mode.toLowerCase(), priceKobo: price?.toString() ?? null, currency: m.currency, trialDays: pricing.trialDays, graceDays: pricing.graceDays },
    // why nothing is billed yet, when nothing is
    waitingFor: pricing.mode !== 'SUBSCRIPTION' || !price ? null : !m.enabledProducts.includes(PRODUCT) || !m.setupDone.includes(PRODUCT) ? 'setup' : !m.liveEnabled ? 'live' : null,
    subscription: live
      ? {
          status: sub.status.toLowerCase(),
          amountKobo: (price ?? sub.amountKobo).toString(),
          currency: sub.currency,
          trialEndsAt: sub.status === 'TRIALING' && sub.trialEndsAt ? formatDay(sub.trialEndsAt) : null,
          nextChargeOn: sub.status === 'ACTIVE' && sub.currentPeriodEnd ? formatDay(sub.currentPeriodEnd) : sub.status === 'TRIALING' && sub.authorizationEnc && sub.trialEndsAt ? formatDay(sub.trialEndsAt) : null,
          pastDueSince: sub.pastDueSince ? formatDay(sub.pastDueSince) : null,
          pausesOn: (() => {
            const p = pausesOn(sub, pricing.graceDays);
            return p ? formatDay(p) : null;
          })(),
          salesPaused: salesPaused(pricing, sub, day),
          card: sub.authorizationEnc ? { brand: sub.cardBrand ?? 'card', last4: sub.cardLast4 ?? '' } : null,
          canPayNow: sub.status === 'PAST_DUE',
          canAddCard: sub.status === 'TRIALING' || sub.status === 'ACTIVE',
        }
      : null,
    cardCheckKobo: CARD_CHECK_KOBO.toString(),
    invoices: invoices.map(invoiceView),
  };
}

/** Is this store's live affiliate selling paused for an unpaid subscription? */
export async function affiliateSalesPaused(merchantId: string): Promise<boolean> {
  const pricing = await affiliatesPricing();
  if (pricing.mode !== 'SUBSCRIPTION') return false;
  const sub = await db.subscription.findUnique({ where: { merchantId_product: { merchantId, product: PRODUCT } }, select: { status: true, pastDueSince: true } });
  return salesPaused(pricing, sub, today());
}

/**
 * Start a payment on Paystack's page. `pay`: a month now (when past due), which also saves the
 * card. `card`: a small card check, refunded at once, to save or change the card.
 */
export async function startCheckout(m: Merchant, what: 'pay' | 'card', userId: string, ip?: string): Promise<{ url: string; reference: string }> {
  const { pricing, sub } = await storeSubscription(m);
  if (pricing.mode !== 'SUBSCRIPTION' || !sub || sub.status === 'CANCELLED') throw conflict('not_billed', "Affiliates is free for your account, so there's nothing to pay.");
  const price = priceFor(pricing, sub.currency);
  if (what === 'pay' && sub.status !== 'PAST_DUE') throw conflict('nothing_due', 'Nothing is due right now.');
  if (what === 'card' && !(sub.status === 'TRIALING' || sub.status === 'ACTIVE')) throw conflict('pay_instead', 'Pay what is due instead: that saves your card too.');
  if (what === 'pay' && !price) throw conflict('not_billed', "Affiliates is free for your account, so there's nothing to pay.");

  const day = today();
  const amount = what === 'pay' ? (price as bigint) : CARD_CHECK_KOBO;
  const inv = await db.subscriptionInvoice.create({
    data: { subscriptionId: sub.id, kind: what === 'pay' ? 'PERIOD' : 'CARD', auto: false, amountKobo: amount, currency: sub.currency, periodStart: day, periodEnd: what === 'pay' ? addMonthsClamped(day, 1) : day, reference: invoiceReference() },
  });
  const started = await paystack.initialize(
    { mode: billingMode(), currency: sub.currency },
    {
      email: sub.billingEmail ?? m.email,
      amount,
      currency: sub.currency,
      reference: inv.reference,
      callback_url: billingLink(inv.reference),
      cancel_url: billingLink(),
      subaccount: null,
      transaction_charge: 0n,
      metadata: { subscriptionId: sub.id, product: PRODUCT, kind: what === 'pay' ? 'subscription' : 'subscription_card' },
    },
  );
  await audit({ actorType: 'MERCHANT_USER', actorId: userId, merchantId: m.id, action: what === 'pay' ? 'billing.pay_started' : 'billing.card_started', targetType: 'SubscriptionInvoice', targetId: inv.id, after: { amount: amount.toString(), currency: sub.currency }, ip });
  return { url: started.authorization_url, reference: inv.reference };
}

/** The store came back from Paystack's page: ask Paystack how it went. */
export async function confirmCheckout(m: Merchant, reference: string): Promise<{ status: string; kind: string }> {
  const inv = await db.subscriptionInvoice.findFirst({ where: { reference, subscription: { merchantId: m.id } } });
  if (!inv) throw notFound('Payment');
  const after = await checkInvoice(inv);
  return { status: invoiceView(after).status, kind: inv.kind.toLowerCase() };
}

/** Remove the saved card (only when nothing would need it: not while a month is being charged). */
export async function removeCard(m: Merchant, userId: string, ip?: string): Promise<void> {
  const sub = await db.subscription.findUnique({ where: { merchantId_product: { merchantId: m.id, product: PRODUCT } } });
  if (!sub?.authorizationEnc) return;
  await db.subscription.update({ where: { id: sub.id }, data: { authorizationEnc: null, cardLast4: null, cardBrand: null } });
  await audit({ actorType: 'MERCHANT_USER', actorId: userId, merchantId: m.id, action: 'billing.card_removed', targetType: 'Subscription', targetId: sub.id, before: { card: `${sub.cardBrand} ${sub.cardLast4}` }, ip });
}

// ---------------------------------------------------------------- staff

const staffInclude = {
  merchant: { select: { id: true, businessName: true, currency: true } },
  invoices: { where: { kind: 'PERIOD', status: 'PAID' }, select: { amountKobo: true, paidAt: true }, orderBy: { paidAt: 'desc' } },
} satisfies Prisma.SubscriptionInclude;
type StaffSub = Prisma.SubscriptionGetPayload<{ include: typeof staffInclude }>;

/** One subscription as the console shows it (the table, and the store's page). */
const staffRow = (pricing: AffiliatesPricing, day: Date, s: StaffSub) => ({
  id: s.id,
  merchant: { id: s.merchant.id, name: s.merchant.businessName },
  status: s.status.toLowerCase(),
  currency: s.currency,
  priceKobo: (priceFor(pricing, s.currency) ?? s.amountKobo).toString(),
  trialEndsAt: s.status === 'TRIALING' && s.trialEndsAt ? formatDay(s.trialEndsAt) : null,
  currentPeriodEnd: s.currentPeriodEnd ? formatDay(s.currentPeriodEnd) : null,
  pastDueSince: s.pastDueSince ? formatDay(s.pastDueSince) : null,
  salesPaused: salesPaused(pricing, s, day),
  card: s.authorizationEnc ? `${s.cardBrand ?? 'card'} •••• ${s.cardLast4 ?? ''}` : null,
  paidTotalKobo: s.invoices.reduce((t, i) => t + i.amountKobo, 0n).toString(),
  lastPaidAt: s.invoices[0]?.paidAt ?? null,
});

export async function adminSubscriptions(status?: string) {
  const pricing = await affiliatesPricing();
  const day = today();
  const rows = await db.subscription.findMany({
    where: { product: PRODUCT, ...(status ? { status: status.toUpperCase() as Subscription['status'] } : {}) },
    orderBy: { updatedAt: 'desc' },
    take: 200,
    include: staffInclude,
  });
  const counts = await db.subscription.groupBy({ by: ['status'], where: { product: PRODUCT }, _count: { _all: true } });
  return {
    counts: Object.fromEntries(['TRIALING', 'ACTIVE', 'PAST_DUE', 'CANCELLED'].map((s) => [s.toLowerCase(), counts.find((c) => c.status === s)?._count._all ?? 0])),
    rows: rows.map((s) => staffRow(pricing, day, s)),
  };
}

/** One store's subscription for the console (null when it has none). */
export async function adminStoreSubscription(merchantId: string) {
  const s = await db.subscription.findFirst({ where: { merchantId, product: PRODUCT }, include: staffInclude });
  return s ? staffRow(await affiliatesPricing(), today(), s) : null;
}

/**
 * Staff give a store free days: a trial runs longer, a paid month ends later, and a past-due store
 * gets a fresh trial of that many days (sales resume at once).
 */
export async function giveFreeDays(id: string, days: number, adminId: string, ip?: string) {
  const sub = await db.subscription.findUnique({ where: { id } });
  if (!sub) throw notFound('Subscription');
  if (sub.status === 'CANCELLED') throw badRequest('not_billed', "This store isn't billed (its currency has no price).");
  const day = today();
  const data =
    sub.status === 'TRIALING'
      ? { trialEndsAt: addDays(sub.trialEndsAt && sub.trialEndsAt > day ? sub.trialEndsAt : day, days) }
      : sub.status === 'ACTIVE'
        ? { currentPeriodEnd: addDays(sub.currentPeriodEnd && sub.currentPeriodEnd > day ? sub.currentPeriodEnd : day, days) }
        : { status: 'TRIALING' as const, trialEndsAt: addDays(day, days), pastDueSince: null };
  const after = await db.subscription.update({ where: { id }, data });
  await audit({ actorType: 'ADMIN', actorId: adminId, merchantId: sub.merchantId, action: 'billing.free_days', targetType: 'Subscription', targetId: id, before: { status: sub.status, trialEndsAt: sub.trialEndsAt, currentPeriodEnd: sub.currentPeriodEnd }, after: { days, status: after.status, trialEndsAt: after.trialEndsAt, currentPeriodEnd: after.currentPeriodEnd }, ip });
  return after;
}
```
