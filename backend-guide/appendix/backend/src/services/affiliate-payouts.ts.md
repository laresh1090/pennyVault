# backend/src/services/affiliate-payouts.ts

Copy this file to `project/backend/src/services/affiliate-payouts.ts`. 650 lines. Generated from the real code: do not edit here.

```ts
import type { Affiliate, AffiliatePayout, AffiliatePayoutItem, Merchant, Mode, PayoutStatus, Prisma } from '@prisma/client';
import { config } from '../config';
import { db } from '../db';
import { logger } from '../logger';
import { audit } from '../lib/audit';
import { decrypt, encrypt, randomString } from '../lib/crypto';
import { today } from '../lib/dates';
import { AppError, badRequest, conflict, notFound } from '../lib/errors';
import { formatMoney } from '../lib/format';
import { keyLooksRight, storePaystack, transferDone, type Balance } from '../lib/store-paystack';
import { enqueue } from '../jobs/queue';
import { isPayoutDay, lagosYear, payableTotals, withholding } from './affiliate-math';
import { emitEvent } from './merchant-webhooks';
import { notify } from './notifications';

/*
 * Affiliate payouts (Affiliates A5). PennyVault never holds the money.
 *
 *   1. On the program's payout day (Fridays, or the month's last working day) the `payouts.daily`
 *      job makes a DRAFT batch per store, mode and currency: everyone whose AVAILABLE balance
 *      (refund cuts included) is at least the program's minimum and who has bank details. Their
 *      commissions move to IN_PAYOUT so nothing changes under the store while it reviews. The
 *      store can also prepare one at any time. A second run adds new money to the open draft.
 *   2. The store takes lines out if it wants (that money goes back to AVAILABLE), then either
 *        - pays with Paystack: transfers from the store's OWN Paystack balance (its secret key,
 *          encrypted in MerchantPaystackLink). `payouts.send` sends them, `payouts.check` asks
 *          Paystack how each one ended (Paystack tells the store's server, not ours);
 *        - or marks it paid after paying from its bank app (CSV export for the bank).
 *   3. Paid lines: commissions PAID, email to the partner, `payout.paid` webhook. Failed lines:
 *      commissions back to AVAILABLE (into the next payout), email, `payout.failed` webhook.
 *
 * Withholding tax (E2): if the store set a rate (program.taxBps), each line keeps what was earned
 * (grossKobo), the tax kept back (taxKobo) and what is sent (amountKobo = gross - tax). Transfers,
 * the bank CSV and the payout totals use what is sent; the store pays the tax office itself. A
 * yearly statement per partner (taxStatement / partnerStatement) adds up the paid lines.
 */

const firstName = (name: string) => name.trim().split(/\s+/)[0];
const portalLink = (slug: string) => `${config.CHECKOUT_URL}/partners?store=${slug}`;
const dashboardLink = (id?: string) => `${config.MERCHANT_APP_URL}/dashboard/affiliates?tab=payouts${id ? `&payout=${id}` : ''}`;
const last4 = (acct: string | null) => (acct ? `•••• ${acct.slice(-4)}` : null);

/** Paystack transfer references: lowercase letters, digits, - and _ only. */
export const payoutReference = () => `pvaf_${Date.now().toString(36)}_${randomString(14).toLowerCase()}`;

/** Paying only goes to people still in the program (paused people keep what they earned). */
const PAYABLE_PEOPLE: Prisma.AffiliateWhereInput = { status: { in: ['ACTIVE', 'PAUSED'] } };

// ---------------------------------------------------------------- the store's Paystack key

export async function paystackLinks(merchantId: string) {
  const rows = await db.merchantPaystackLink.findMany({ where: { merchantId } });
  const view = (mode: Mode) => {
    const r = rows.find((x) => x.mode === mode);
    return r ? { last4: r.last4, checkedAt: r.checkedAt } : null;
  };
  return { TEST: view('TEST'), LIVE: view('LIVE') };
}

/** Check the key with Paystack, then keep it encrypted. */
export async function connectPaystack(m: Merchant, mode: Mode, secretKey: string, userId: string, ip?: string) {
  const key = secretKey.trim();
  if (!keyLooksRight(mode, key)) {
    throw badRequest('invalid_input', `Paste your ${mode === 'LIVE' ? 'live' : 'test'} secret key: it starts with ${mode === 'LIVE' ? 'sk_live_' : 'sk_test_'}.`, {
      secretKey: [`Starts with ${mode === 'LIVE' ? 'sk_live_' : 'sk_test_'}`],
    });
  }
  const balances = await storePaystack.balance(key);
  const now = new Date();
  await db.merchantPaystackLink.upsert({
    where: { merchantId_mode: { merchantId: m.id, mode } },
    create: { merchantId: m.id, mode, secretEnc: encrypt(key), last4: key.slice(-4), checkedAt: now },
    update: { secretEnc: encrypt(key), last4: key.slice(-4), checkedAt: now },
  });
  // A new key may be a different Paystack account: its transfer recipients must be made again.
  await db.affiliate.updateMany({ where: { merchantId: m.id }, data: mode === 'LIVE' ? { recipientLive: null } : { recipientTest: null } });
  await audit({ actorType: 'MERCHANT_USER', actorId: userId, merchantId: m.id, action: 'affiliates.paystack.connect', after: { mode, last4: key.slice(-4) }, ip });
  return { last4: key.slice(-4), checkedAt: now, balances: balanceView(balances) };
}

export async function disconnectPaystack(m: Merchant, mode: Mode, userId: string, ip?: string) {
  const sending = await db.affiliatePayout.count({ where: { merchantId: m.id, mode, status: 'PROCESSING' } });
  if (sending) throw conflict('payout_in_progress', 'A payout is still being sent with this key. Wait until it finishes.');
  const gone = await db.merchantPaystackLink.deleteMany({ where: { merchantId: m.id, mode } });
  if (gone.count) await audit({ actorType: 'MERCHANT_USER', actorId: userId, merchantId: m.id, action: 'affiliates.paystack.disconnect', after: { mode }, ip });
}

async function storeSecret(merchantId: string, mode: Mode): Promise<string | null> {
  const link = await db.merchantPaystackLink.findUnique({ where: { merchantId_mode: { merchantId, mode } } });
  return link ? decrypt(link.secretEnc) : null;
}

const balanceView = (b: Balance[]) => b.map((x) => ({ currency: x.currency, balanceKobo: BigInt(x.balance) }));

/** The store's Paystack balance in one currency (null: not connected, or Paystack didn't answer). */
export async function storeBalance(merchantId: string, mode: Mode, currency: string): Promise<{ connected: boolean; balanceKobo: bigint | null; error?: string }> {
  const secret = await storeSecret(merchantId, mode);
  if (!secret) return { connected: false, balanceKobo: null };
  try {
    const row = (await storePaystack.balance(secret)).find((b) => b.currency === currency);
    return { connected: true, balanceKobo: row ? BigInt(row.balance) : 0n };
  } catch (err) {
    return { connected: true, balanceKobo: null, error: err instanceof AppError ? err.message : 'Paystack did not answer.' };
  }
}

// ---------------------------------------------------------------- drafts

export interface PrepareResult {
  payouts: AffiliatePayout[];
  /** people owed at least the minimum who haven't added a bank account */
  noBank: number;
}

/**
 * Make (or add to) the DRAFT payout for each currency. Safe to run twice: commissions already in
 * a payout are skipped, and an advisory lock keeps two runs from making two drafts.
 */
export async function prepareDraft(m: Merchant, mode: Mode, opts: { now?: Date; createdById?: string | null; notifyStore?: boolean } = {}): Promise<PrepareResult> {
  const now = opts.now ?? new Date();
  const program = await db.affiliateProgram.findUnique({ where: { merchantId: m.id } });
  if (!program) return { payouts: [], noBank: 0 };

  const rows = await db.commission.findMany({
    where: { merchantId: m.id, mode, status: 'AVAILABLE', payoutItemId: null, affiliate: PAYABLE_PEOPLE },
    select: { id: true, affiliateId: true, amountKobo: true, currency: true },
  });
  const currencies = [...new Set(rows.map((r) => r.currency))];
  const out: AffiliatePayout[] = [];
  let noBank = 0;

  for (const currency of currencies) {
    const mine = rows.filter((r) => r.currency === currency);
    const totals = payableTotals(mine, program.minPayoutKobo);
    if (!totals.size) continue;
    const people = await db.affiliate.findMany({ where: { id: { in: [...totals.keys()] } } });
    const banked = people.filter((a) => a.accountNumber && a.bankCode);
    noBank += people.length - banked.length;
    if (!banked.length) continue;

    const { payout, created } = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 AS ok FROM (SELECT pg_advisory_xact_lock(hashtext(${`payout:${m.id}:${mode}:${currency}`}))) AS l`;
      const open = await tx.affiliatePayout.findFirst({ where: { merchantId: m.id, mode, currency, status: 'DRAFT' }, include: { items: true } });
      const payout = open ?? (await tx.affiliatePayout.create({ data: { merchantId: m.id, mode, currency, periodEnd: today(now), createdById: opts.createdById ?? null } }));
      const items = open?.items ?? [];
      const takenOut = new Set(items.filter((i) => i.status === 'REMOVED').map((i) => i.affiliateId));

      for (const a of banked) {
        if (takenOut.has(a.id)) continue; // the store took them out of this batch: next one
        const ids = mine.filter((r) => r.affiliateId === a.id).map((r) => r.id);
        // re-read inside the lock: a parallel run may have taken some of these already
        const fresh = await tx.commission.findMany({ where: { id: { in: ids }, status: 'AVAILABLE', payoutItemId: null }, select: { id: true, amountKobo: true } });
        const total = fresh.reduce((s, c) => s + c.amountKobo, 0n);
        if (total <= 0n) continue;
        const pending = items.find((i) => i.affiliateId === a.id && i.status === 'PENDING');
        const bank = { bankName: a.bankName, accountNumber: a.accountNumber, accountName: a.accountName };
        const amounts = lineAmounts((pending?.grossKobo ?? 0n) + total, program.taxBps);
        const item = pending
          ? await tx.affiliatePayoutItem.update({ where: { id: pending.id }, data: { ...amounts, ...bank } })
          : await tx.affiliatePayoutItem.create({ data: { payoutId: payout.id, affiliateId: a.id, reference: payoutReference(), ...amounts, ...bank } });
        await tx.commission.updateMany({ where: { id: { in: fresh.map((c) => c.id) } }, data: { status: 'IN_PAYOUT', payoutItemId: item.id } });
      }
      const updated = await recountTotal(tx, payout.id);
      return { payout: updated, created: !open };
    });

    if (payout.totalKobo <= 0n && created) {
      await db.affiliatePayout.update({ where: { id: payout.id }, data: { status: 'CANCELLED' } });
      continue;
    }
    out.push(payout);
    if (created && opts.notifyStore) {
      const count = await db.affiliatePayoutItem.count({ where: { payoutId: payout.id, status: 'PENDING' } });
      await notify({
        mode,
        channel: 'EMAIL',
        to: m.email,
        template: 'merchant_affiliate_payout_ready',
        data: { people: String(count), total: formatMoney(payout.totalKobo, currency), noBank: noBank ? String(noBank) : '', test: mode === 'TEST' ? 'yes' : '', link: dashboardLink(payout.id) },
        dedupeKey: `aff-payout-ready:${payout.id}`,
      });
    }
  }
  return { payouts: out, noBank };
}

/** What one line earned, the tax kept back and what is sent. */
function lineAmounts(grossKobo: bigint, taxBps: number) {
  const { taxKobo, netKobo } = withholding(grossKobo, taxBps);
  return { grossKobo, taxBps: taxKobo > 0n ? taxBps : 0, taxKobo, amountKobo: netKobo };
}

async function recountTotal(tx: Prisma.TransactionClient, payoutId: string): Promise<AffiliatePayout> {
  const sum = await tx.affiliatePayoutItem.aggregate({ where: { payoutId, status: { in: ['PENDING', 'SENDING', 'PAID'] } }, _sum: { amountKobo: true, taxKobo: true } });
  return tx.affiliatePayout.update({ where: { id: payoutId }, data: { totalKobo: sum._sum.amountKobo ?? 0n, taxKobo: sum._sum.taxKobo ?? 0n } });
}

/** The store changed its tax rate: the lines of drafts it hasn't paid yet use the new one. */
export async function retaxDrafts(merchantId: string, taxBps: number): Promise<number> {
  const drafts = await db.affiliatePayout.findMany({ where: { merchantId, status: 'DRAFT' }, select: { id: true } });
  let lines = 0;
  for (const d of drafts) {
    await db.$transaction(async (tx) => {
      const items = await tx.affiliatePayoutItem.findMany({ where: { payoutId: d.id, status: 'PENDING' } });
      for (const i of items) await tx.affiliatePayoutItem.update({ where: { id: i.id }, data: lineAmounts(i.grossKobo, taxBps) });
      lines += items.length;
      await recountTotal(tx, d.id);
    });
  }
  return lines;
}

/** The payout day job: a draft for every store whose payout day is today. */
export async function runPayoutDay(now: Date = new Date()): Promise<{ drafts: number }> {
  const programs = await db.affiliateProgram.findMany({ include: { merchant: true } });
  let drafts = 0;
  for (const p of programs) {
    if (!p.merchant.enabledProducts.includes('affiliates') || !isPayoutDay(today(now), p.payoutSchedule)) continue;
    for (const mode of p.merchant.liveEnabled ? (['TEST', 'LIVE'] as Mode[]) : (['TEST'] as Mode[])) {
      try {
        drafts += (await prepareDraft(p.merchant, mode, { now, notifyStore: true })).payouts.length;
      } catch (err) {
        logger.error({ err, merchantId: p.merchantId, mode }, 'affiliate payout draft failed');
      }
    }
  }
  return { drafts };
}

// ---------------------------------------------------------------- reading

const itemInclude = { affiliate: { select: { id: true, name: true, email: true, code: true, status: true, bankName: true, accountNumber: true, accountName: true } } } satisfies Prisma.AffiliatePayoutItemInclude;
type ItemRow = Prisma.AffiliatePayoutItemGetPayload<{ include: typeof itemInclude }>;

function payoutView(p: AffiliatePayout & { _count?: { items: number } }, counts?: Record<string, number>) {
  return {
    id: p.id,
    status: p.status,
    method: p.method,
    currency: p.currency,
    totalKobo: p.totalKobo,
    taxKobo: p.taxKobo,
    periodEnd: p.periodEnd.toISOString().slice(0, 10),
    paidAt: p.paidAt,
    createdAt: p.createdAt,
    counts: counts ?? null,
  };
}

const itemView = (i: ItemRow) => ({
  id: i.id,
  status: i.status,
  grossKobo: i.grossKobo,
  taxBps: i.taxBps,
  taxKobo: i.taxKobo,
  amountKobo: i.amountKobo,
  reference: i.reference,
  bankName: i.bankName,
  accountNumber: i.accountNumber,
  accountName: i.accountName,
  failureReason: i.failureReason,
  paidAt: i.paidAt,
  affiliate: { id: i.affiliate.id, name: i.affiliate.name, email: i.affiliate.email, code: i.affiliate.code, status: i.affiliate.status },
});

async function countsFor(ids: string[]) {
  const rows = await db.affiliatePayoutItem.groupBy({ by: ['payoutId', 'status'], where: { payoutId: { in: ids } }, _count: true });
  const out = new Map<string, Record<string, number>>();
  for (const r of rows) {
    const c = out.get(r.payoutId) ?? {};
    c[r.status] = r._count;
    out.set(r.payoutId, c);
  }
  return out;
}

const PAGE = 25;

export async function listPayouts(merchantId: string, mode: Mode, page: number) {
  const where: Prisma.AffiliatePayoutWhereInput = { merchantId, mode, NOT: { status: 'CANCELLED', totalKobo: 0n } };
  const [rows, total] = await Promise.all([
    db.affiliatePayout.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (page - 1) * PAGE, take: PAGE }),
    db.affiliatePayout.count({ where }),
  ]);
  const counts = await countsFor(rows.map((r) => r.id));
  return { payouts: rows.map((p) => payoutView(p, counts.get(p.id) ?? {})), total, page, pageSize: PAGE };
}

/** What is owed right now and not in a payout yet (for the "prepare payout" button). */
export async function owedSummary(m: Merchant, mode: Mode) {
  const program = await db.affiliateProgram.findUnique({ where: { merchantId: m.id } });
  const rows = await db.commission.findMany({
    where: { merchantId: m.id, mode, status: 'AVAILABLE', payoutItemId: null, affiliate: PAYABLE_PEOPLE },
    select: { affiliateId: true, amountKobo: true, currency: true },
  });
  const totals = payableTotals(rows, program?.minPayoutKobo ?? 0n);
  const people = await db.affiliate.findMany({ where: { id: { in: [...totals.keys()] } }, select: { id: true, accountNumber: true } });
  const banked = new Set(people.filter((a) => a.accountNumber).map((a) => a.id));
  let readyKobo = 0n;
  let noBankKobo = 0n;
  for (const [id, t] of totals) {
    if (banked.has(id)) readyKobo += t;
    else noBankKobo += t;
  }
  return { ready: banked.size, readyKobo, noBank: totals.size - banked.size, noBankKobo, currency: m.currency, schedule: program?.payoutSchedule ?? null };
}

export async function payoutDetail(m: Merchant, mode: Mode, id: string) {
  const p = await db.affiliatePayout.findFirst({ where: { id, merchantId: m.id, mode }, include: { items: { include: itemInclude, orderBy: { amountKobo: 'desc' } } } });
  if (!p) throw notFound('Payout');
  const counts: Record<string, number> = {};
  for (const i of p.items) counts[i.status] = (counts[i.status] ?? 0) + 1;
  const paystack = p.status === 'DRAFT' ? await storeBalance(m.id, mode, p.currency) : null;
  return {
    payout: payoutView(p, counts),
    items: p.items.map(itemView),
    paystack,
  };
}

/** For the bank: one row per partner still in the payout. */
export async function payoutCsv(m: Merchant, mode: Mode, id: string): Promise<{ filename: string; body: string }> {
  const { payout, items } = await payoutDetail(m, mode, id);
  // "Amount" is what the bank sends; with withholding tax on, what was earned and the tax follow it.
  const taxed = items.some((i) => i.taxKobo > 0n);
  const head = ['Name', 'Email', 'Bank', 'Account number', 'Account name', 'Amount', 'Currency', 'Reference', 'Status', ...(taxed ? ['Earned', 'Tax kept back'] : [])];
  const lines = items
    .filter((i) => i.status !== 'REMOVED')
    .map((i) =>
      [i.affiliate.name, i.affiliate.email, i.bankName, i.accountNumber, i.accountName, naira(i.amountKobo), payout.currency, i.reference, i.status, ...(taxed ? [naira(i.grossKobo), naira(i.taxKobo)] : [])]
        .map(csvCell)
        .join(','),
    );
  return { filename: `affiliate-payout-${payout.periodEnd}-${mode.toLowerCase()}.csv`, body: csvBody(head, lines) };
}

const naira = (kobo: bigint) => (Number(kobo) / 100).toFixed(2);
const csvBody = (head: string[], lines: string[]) => [head.join(','), ...lines].join('\r\n') + '\r\n';

function csvCell(v: string | number | null | undefined) {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // never let a spreadsheet run a formula
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// ---------------------------------------------------------------- changing a draft

async function draftOf(m: Merchant, mode: Mode, id: string) {
  const p = await db.affiliatePayout.findFirst({ where: { id, merchantId: m.id, mode } });
  if (!p) throw notFound('Payout');
  if (p.status !== 'DRAFT') throw conflict('invalid_status', 'This payout has already been sent or cancelled.');
  return p;
}

/** Take one partner out of the draft: their money goes back to "ready" for the next payout. */
export async function removeItem(m: Merchant, mode: Mode, payoutId: string, itemId: string, userId: string) {
  const p = await draftOf(m, mode, payoutId);
  await db.$transaction(async (tx) => {
    const moved = await tx.affiliatePayoutItem.updateMany({ where: { id: itemId, payoutId: p.id, status: 'PENDING' }, data: { status: 'REMOVED' } });
    if (!moved.count) throw notFound('Line');
    await tx.commission.updateMany({ where: { payoutItemId: itemId, status: 'IN_PAYOUT' }, data: { status: 'AVAILABLE', payoutItemId: null } });
    await recountTotal(tx, p.id);
  });
  await audit({ actorType: 'MERCHANT_USER', actorId: userId, merchantId: m.id, action: 'affiliates.payout.remove_line', targetType: 'AffiliatePayout', targetId: p.id, after: { itemId } });
  return payoutDetail(m, mode, p.id);
}

export async function cancelPayout(m: Merchant, mode: Mode, id: string, userId: string) {
  const p = await draftOf(m, mode, id);
  await db.$transaction(async (tx) => {
    const claimed = await tx.affiliatePayout.updateMany({ where: { id: p.id, status: 'DRAFT' }, data: { status: 'CANCELLED' } });
    if (!claimed.count) throw conflict('invalid_status', 'This payout has already been sent or cancelled.');
    const items = await tx.affiliatePayoutItem.findMany({ where: { payoutId: p.id, status: 'PENDING' }, select: { id: true } });
    await tx.commission.updateMany({ where: { payoutItemId: { in: items.map((i) => i.id) }, status: 'IN_PAYOUT' }, data: { status: 'AVAILABLE', payoutItemId: null } });
    await tx.affiliatePayoutItem.updateMany({ where: { payoutId: p.id, status: 'PENDING' }, data: { status: 'REMOVED' } });
  });
  await audit({ actorType: 'MERCHANT_USER', actorId: userId, merchantId: m.id, action: 'affiliates.payout.cancel', targetType: 'AffiliatePayout', targetId: p.id });
  return payoutDetail(m, mode, p.id);
}

// ---------------------------------------------------------------- paying

/** The store paid from its own bank: every line is paid now. */
export async function markPaid(m: Merchant, mode: Mode, id: string, userId: string, ip?: string) {
  const p = await draftOf(m, mode, id);
  const now = new Date();
  const items = await db.$transaction(async (tx) => {
    const claimed = await tx.affiliatePayout.updateMany({ where: { id: p.id, status: 'DRAFT' }, data: { status: 'PAID', method: 'MANUAL', paidById: userId, paidAt: now } });
    if (!claimed.count) throw conflict('invalid_status', 'This payout has already been sent or cancelled.');
    const items = await tx.affiliatePayoutItem.findMany({ where: { payoutId: p.id, status: 'PENDING' } });
    if (!items.length) throw badRequest('payout_empty', 'There is nobody left in this payout.');
    await tx.affiliatePayoutItem.updateMany({ where: { id: { in: items.map((i) => i.id) } }, data: { status: 'PAID', paidAt: now } });
    await tx.commission.updateMany({ where: { payoutItemId: { in: items.map((i) => i.id) }, status: 'IN_PAYOUT' }, data: { status: 'PAID' } });
    return items;
  });
  await audit({ actorType: 'MERCHANT_USER', actorId: userId, merchantId: m.id, action: 'affiliates.payout.mark_paid', targetType: 'AffiliatePayout', targetId: p.id, after: { lines: items.length, totalKobo: p.totalKobo.toString() }, ip });
  for (const i of items) await afterItem(m, mode, { ...p, method: 'MANUAL' }, i.id, 'paid');
  return payoutDetail(m, mode, p.id);
}

/** Check the key and the balance, then send the transfers in the background. */
export async function payWithPaystack(m: Merchant, mode: Mode, id: string, userId: string, ip?: string) {
  const p = await draftOf(m, mode, id);
  const lines = await db.affiliatePayoutItem.count({ where: { payoutId: p.id, status: 'PENDING' } });
  if (!lines) throw badRequest('payout_empty', 'There is nobody left in this payout.');
  const secret = await storeSecret(m.id, mode);
  if (!secret) throw badRequest('paystack_not_connected', 'Connect your Paystack account for payouts first (Settings → Integration).');
  const balance = (await storePaystack.balance(secret)).find((b) => b.currency === p.currency);
  const have = BigInt(balance?.balance ?? 0);
  if (have < p.totalKobo) {
    throw badRequest('balance_too_low', `Your Paystack balance is ${formatMoney(have, p.currency)}; this payout needs ${formatMoney(p.totalKobo, p.currency)}. Top up your Paystack balance, or pay from your bank and mark it as paid.`);
  }
  const claimed = await db.affiliatePayout.updateMany({ where: { id: p.id, status: 'DRAFT' }, data: { status: 'PROCESSING', method: 'PAYSTACK', paidById: userId } });
  if (!claimed.count) throw conflict('invalid_status', 'This payout has already been sent or cancelled.');
  await audit({ actorType: 'MERCHANT_USER', actorId: userId, merchantId: m.id, action: 'affiliates.payout.paystack', targetType: 'AffiliatePayout', targetId: p.id, after: { lines, totalKobo: p.totalKobo.toString() }, ip });
  await enqueue('payouts.send', { payoutId: p.id }, `payout-send-${p.id}`);
  return payoutDetail(m, mode, p.id);
}

const OTP_REASON = "Paystack wants an OTP for each transfer. Turn off 'Confirm transfers with OTP' in Paystack (Settings → Preferences), then pay again.";

/** The `payouts.send` job: one transfer per line still PENDING. Safe to run twice. */
export async function sendPayoutTransfers(payoutId: string): Promise<void> {
  const p = await db.affiliatePayout.findUnique({ where: { id: payoutId }, include: { merchant: true } });
  if (!p || p.status !== 'PROCESSING') return;
  const secret = await storeSecret(p.merchantId, p.mode);
  const items = await db.affiliatePayoutItem.findMany({ where: { payoutId, status: 'PENDING' }, include: { affiliate: true } });

  for (const item of items) {
    const claimed = await db.affiliatePayoutItem.updateMany({ where: { id: item.id, status: 'PENDING' }, data: { status: 'SENDING' } });
    if (!claimed.count) continue;
    if (!secret) {
      await settleItem(p.merchant, p, item.id, 'failed', 'The store disconnected its Paystack account.');
      continue;
    }
    const a = item.affiliate;
    if (!a.accountNumber || !a.bankCode) {
      await settleItem(p.merchant, p, item.id, 'failed', 'No bank details.');
      continue;
    }
    try {
      const recipient = await recipientFor(secret, a, p.mode, p.currency);
      // the bank they have now is the one paid
      await db.affiliatePayoutItem.update({ where: { id: item.id }, data: { bankName: a.bankName, accountNumber: a.accountNumber, accountName: a.accountName } });
      const t = await storePaystack.transfer(secret, {
        amount: item.amountKobo,
        recipient,
        reference: item.reference,
        reason: `${p.merchant.businessName} partner commission`.slice(0, 100),
        currency: p.currency,
      });
      await db.affiliatePayoutItem.update({ where: { id: item.id }, data: { transferCode: t.transfer_code } });
      if (t.status === 'otp') await settleItem(p.merchant, p, item.id, 'failed', OTP_REASON);
      else {
        const done = transferDone(t.status);
        if (done) await settleItem(p.merchant, p, item.id, done, t.reason ?? null);
      }
    } catch (err) {
      // Not reachable: the transfer may or may not exist, so leave it SENDING for the check job.
      if (err instanceof AppError && err.code === 'paystack_unreachable') continue;
      const reason = err instanceof AppError ? err.message : 'The transfer could not be started.';
      if (err instanceof AppError && err.code === 'paystack_key_invalid') await db.affiliate.updateMany({ where: { merchantId: p.merchantId }, data: p.mode === 'LIVE' ? { recipientLive: null } : { recipientTest: null } });
      await settleItem(p.merchant, p, item.id, 'failed', reason);
    }
  }
  await checkPayout(payoutId);
}

async function recipientFor(secret: string, a: Affiliate, mode: Mode, currency: string): Promise<string> {
  const saved = mode === 'LIVE' ? a.recipientLive : a.recipientTest;
  if (saved) return saved;
  const code = await storePaystack.createRecipient(secret, { name: a.accountName || a.name, accountNumber: a.accountNumber!, bankCode: a.bankCode!, currency });
  await db.affiliate.update({ where: { id: a.id }, data: mode === 'LIVE' ? { recipientLive: code } : { recipientTest: code } });
  return code;
}

/** Ask Paystack how each sent transfer ended; close the payout when every line is done. */
export async function checkPayout(payoutId: string, now: Date = new Date()): Promise<void> {
  const p = await db.affiliatePayout.findUnique({ where: { id: payoutId }, include: { merchant: true } });
  if (!p || p.status !== 'PROCESSING') return;
  const secret = await storeSecret(p.merchantId, p.mode);
  const sending = await db.affiliatePayoutItem.findMany({ where: { payoutId, status: 'SENDING' } });
  for (const item of sending) {
    if (!secret) {
      await settleItem(p.merchant, p, item.id, 'failed', 'The store disconnected its Paystack account.');
      continue;
    }
    try {
      const t = await storePaystack.verifyTransfer(secret, item.reference);
      const done = t.status === 'otp' ? 'failed' : transferDone(t.status);
      if (done) await settleItem(p.merchant, p, item.id, done, t.status === 'otp' ? OTP_REASON : (t.reason ?? null));
    } catch (err) {
      // Paystack has never heard of it and it's been a while: it never left, so it can go again.
      if (err instanceof AppError && err.code === 'paystack_not_found' && now.getTime() - item.updatedAt.getTime() > 30 * 60_000) {
        await settleItem(p.merchant, p, item.id, 'failed', 'The transfer never reached Paystack.');
      } else logger.warn({ err, itemId: item.id }, 'payout transfer check failed; will try again');
    }
  }
  await closeIfDone(p);
}

async function closeIfDone(p: AffiliatePayout & { merchant: Merchant }) {
  const items = await db.affiliatePayoutItem.findMany({ where: { payoutId: p.id, status: { not: 'REMOVED' } } });
  if (items.some((i) => i.status === 'PENDING' || i.status === 'SENDING')) return;
  const paid = items.filter((i) => i.status === 'PAID');
  const failed = items.filter((i) => i.status === 'FAILED');
  const status: PayoutStatus = !failed.length ? 'PAID' : paid.length ? 'PARTLY_PAID' : 'FAILED';
  const sum = (xs: AffiliatePayoutItem[]) => xs.reduce((s, i) => s + i.amountKobo, 0n);
  const tax = paid.reduce((s, i) => s + i.taxKobo, 0n);
  const closed = await db.affiliatePayout.updateMany({ where: { id: p.id, status: 'PROCESSING' }, data: { status, paidAt: new Date(), totalKobo: sum(paid), taxKobo: tax } });
  if (!closed.count) return;
  await notify({
    mode: p.mode,
    channel: 'EMAIL',
    to: p.merchant.email,
    template: 'merchant_affiliate_payout_done',
    data: { paid: formatMoney(sum(paid), p.currency), paidCount: String(paid.length), failed: String(failed.length), failedTotal: formatMoney(sum(failed), p.currency), link: dashboardLink(p.id) },
    dedupeKey: `aff-payout-done:${p.id}`,
  });
}

/** A line is final: paid (commissions PAID) or failed (back to available). Only the first call counts. */
async function settleItem(m: Merchant, p: AffiliatePayout, itemId: string, result: 'paid' | 'failed', reason: string | null) {
  const now = new Date();
  const ok = await db.$transaction(async (tx) => {
    const moved = await tx.affiliatePayoutItem.updateMany({
      where: { id: itemId, status: 'SENDING' },
      data: result === 'paid' ? { status: 'PAID', paidAt: now, failureReason: null } : { status: 'FAILED', failureReason: (reason || 'The bank transfer failed.').slice(0, 300) },
    });
    if (!moved.count) return false;
    await tx.commission.updateMany({ where: { payoutItemId: itemId, status: 'IN_PAYOUT' }, data: result === 'paid' ? { status: 'PAID' } : { status: 'AVAILABLE', payoutItemId: null } });
    return true;
  });
  if (ok) await afterItem(m, p.mode, p, itemId, result);
}

/** Email the partner and tell the store's server. */
async function afterItem(m: Merchant, mode: Mode, p: Pick<AffiliatePayout, 'id' | 'currency' | 'method'>, itemId: string, result: 'paid' | 'failed') {
  const i = await db.affiliatePayoutItem.findUniqueOrThrow({ where: { id: itemId }, include: { affiliate: true } });
  const amount = formatMoney(i.amountKobo, p.currency);
  await notify({
    mode,
    channel: 'EMAIL',
    to: i.affiliate.email,
    template: result === 'paid' ? 'affiliate_paid' : 'affiliate_payout_failed',
    data:
      result === 'paid'
        ? {
            name: firstName(i.affiliate.name),
            store: m.businessName,
            amount,
            earned: i.taxKobo > 0n ? formatMoney(i.grossKobo, p.currency) : '',
            tax: i.taxKobo > 0n ? formatMoney(i.taxKobo, p.currency) : '',
            account: [i.bankName, last4(i.accountNumber)].filter(Boolean).join(' '),
            method: p.method ?? '',
            test: mode === 'TEST' ? 'yes' : '',
            link: portalLink(m.slug),
          }
        : { name: firstName(i.affiliate.name), store: m.businessName, amount, reason: i.failureReason ?? '', link: portalLink(m.slug) },
    dedupeKey: `aff-payout-${result}:${i.id}`,
  });
  await emitEvent({
    merchantId: m.id,
    mode,
    type: result === 'paid' ? 'payout.paid' : 'payout.failed',
    key: `payout.${result}:${i.id}`,
    data: async () => apiPayoutItem(i, p),
  });
}

export function apiPayoutItem(i: AffiliatePayoutItem & { affiliate: Pick<Affiliate, 'id' | 'code' | 'name' | 'email'> }, p: Pick<AffiliatePayout, 'id' | 'currency' | 'method'>) {
  return {
    id: i.id,
    object: 'payout' as const,
    batchId: p.id,
    status: i.status,
    method: p.method,
    grossKobo: i.grossKobo,
    taxKobo: i.taxKobo,
    amountKobo: i.amountKobo,
    currency: p.currency,
    reference: i.reference,
    failureReason: i.failureReason,
    paidAt: i.paidAt,
    affiliate: { id: i.affiliate.id, code: i.affiliate.code, name: i.affiliate.name, email: i.affiliate.email },
  };
}

// ---------------------------------------------------------------- yearly tax statement (E2)

/** Paid lines in a year (Lagos time), added up per partner. */
async function paidInYear(where: Prisma.AffiliatePayoutItemWhereInput, year: number) {
  const { from, to } = lagosYear(year);
  return db.affiliatePayoutItem.groupBy({
    by: ['affiliateId'],
    where: { ...where, status: 'PAID', paidAt: { gte: from, lt: to } },
    _sum: { grossKobo: true, taxKobo: true, amountKobo: true },
    _count: true,
  });
}

/** For the store: one row per partner paid in `year`, what they earned, the tax kept back and what was sent. */
export async function taxStatement(m: Merchant, mode: Mode, year: number) {
  const sums = await paidInYear({ payout: { merchantId: m.id, mode } }, year);
  const people = await db.affiliate.findMany({ where: { id: { in: sums.map((r) => r.affiliateId) } }, select: { id: true, name: true, email: true, code: true, phone: true } });
  const byId = new Map(people.map((a) => [a.id, a]));
  const rows = sums
    .map((r) => {
      const a = byId.get(r.affiliateId)!;
      return { affiliate: a, payouts: r._count, earnedKobo: r._sum.grossKobo ?? 0n, taxKobo: r._sum.taxKobo ?? 0n, paidKobo: r._sum.amountKobo ?? 0n };
    })
    .sort((x, y) => x.affiliate.name.localeCompare(y.affiliate.name));
  const total = (k: 'earnedKobo' | 'taxKobo' | 'paidKobo') => rows.reduce((s, r) => s + r[k], 0n);
  return { year, currency: m.currency, rows, totals: { earnedKobo: total('earnedKobo'), taxKobo: total('taxKobo'), paidKobo: total('paidKobo') } };
}

export async function taxStatementCsv(m: Merchant, mode: Mode, year: number): Promise<{ filename: string; body: string }> {
  const s = await taxStatement(m, mode, year);
  const head = ['Name', 'Email', 'Phone', 'Code', 'Payouts', 'Earned', 'Tax kept back', 'Paid', 'Currency'];
  const lines = s.rows.map((r) => [r.affiliate.name, r.affiliate.email, r.affiliate.phone, r.affiliate.code, r.payouts, naira(r.earnedKobo), naira(r.taxKobo), naira(r.paidKobo), s.currency].map(csvCell).join(','));
  return { filename: `affiliate-tax-statement-${year}-${mode.toLowerCase()}.csv`, body: csvBody(head, lines) };
}

/** For one partner: their year with one store, payout by payout. */
export async function partnerStatement(affiliateId: string, mode: Mode, year: number) {
  const { from, to } = lagosYear(year);
  const items = await db.affiliatePayoutItem.findMany({
    where: { affiliateId, status: 'PAID', paidAt: { gte: from, lt: to }, payout: { mode } },
    orderBy: { paidAt: 'asc' },
    select: { id: true, paidAt: true, grossKobo: true, taxBps: true, taxKobo: true, amountKobo: true },
  });
  const total = (k: 'grossKobo' | 'taxKobo' | 'amountKobo') => items.reduce((s, i) => s + i[k], 0n);
  return { year, lines: items, totals: { earnedKobo: total('grossKobo'), taxKobo: total('taxKobo'), paidKobo: total('amountKobo') } };
}

/** The `payouts.check` job: every payout still being sent. */
export async function runPayoutChecks(now: Date = new Date()): Promise<{ checked: number }> {
  const open = await db.affiliatePayout.findMany({ where: { status: 'PROCESSING' }, select: { id: true } });
  for (const p of open) {
    try {
      const left = await db.affiliatePayoutItem.count({ where: { payoutId: p.id, status: 'PENDING' } });
      if (left) await sendPayoutTransfers(p.id);
      else await checkPayout(p.id, now);
    } catch (err) {
      logger.error({ err, payoutId: p.id }, 'payout check failed');
    }
  }
  return { checked: open.length };
}
```
