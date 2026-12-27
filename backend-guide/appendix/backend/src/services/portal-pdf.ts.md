# backend/src/services/portal-pdf.ts

Copy this file to `project/backend/src/services/portal-pdf.ts`. 220 lines. Generated from the real code: do not edit here.

```ts
/*
 * Receipts and plan statements as PDF files, for the customer portal.
 *
 *   receiptPdf(scope, transactionId)  one payment: who paid what to which store, when, how
 *   statementPdf(scope, planId)       the whole plan: schedule and every payment
 *
 * Both only open the buyer's own payments and plans (404 otherwise). Money is written with the
 * currency code ("NGN 114,400"), because the PDF's built-in fonts have no naira sign.
 */

import { db } from '../db';
import { formatDay } from '../lib/dates';
import { formatLongDate, formatMoney } from '../lib/format';
import { notFound } from '../lib/errors';
import { A4, renderPdf, wrapText, type PdfOp, type Rgb } from '../lib/pdf';
import { chargeFor, termsOf } from './collections-rules';
import { cardLabel } from './plan-emails';
import { loadPortalPlan, type PortalScope } from './portal';

const GREEN: Rgb = [14, 143, 98];
const DARK: Rgb = [16, 60, 59];
const GREY: Rgb = [107, 124, 123];
const RED: Rgb = [180, 35, 24];
const LINE: Rgb = [224, 230, 229];
const LEFT = 48;
const RIGHT = A4.width - 48;
const BOTTOM = A4.height - 70;

const money = (k: bigint, currency: string) => formatMoney(k, currency).replace('₦', 'NGN ');
const day = (d: Date) => formatLongDate(formatDay(d));

/** Builds pages top to bottom, starting a new page when one is full. */
class Pages {
  pages: PdfOp[][] = [[]];
  y = 0;

  constructor(private readonly header: (ops: PdfOp[]) => number) {
    this.y = header(this.current);
  }

  get current(): PdfOp[] {
    return this.pages[this.pages.length - 1];
  }

  /** Make sure `h` points fit, or start a new page. */
  room(h: number) {
    if (this.y + h <= BOTTOM) return;
    this.pages.push([]);
    this.y = this.header(this.current);
  }

  text(text: string, opts: { x?: number; size?: number; bold?: boolean; color?: Rgb; align?: 'left' | 'right' | 'center'; gap?: number } = {}) {
    const size = opts.size ?? 10;
    this.room(size + 6);
    this.current.push({ kind: 'text', x: opts.x ?? LEFT, y: this.y + size, text, size, bold: opts.bold, color: opts.color, align: opts.align });
    this.y += size + (opts.gap ?? 6);
  }

  paragraph(text: string, opts: { size?: number; color?: Rgb } = {}) {
    for (const line of wrapText(text, opts.size ?? 10, RIGHT - LEFT)) this.text(line, { ...opts, gap: 4 });
    this.y += 4;
  }

  rule(gap = 10) {
    this.room(gap * 2);
    this.y += gap;
    this.current.push({ kind: 'line', x1: LEFT, y1: this.y, x2: RIGHT, y2: this.y, color: LINE });
    this.y += gap;
  }

  /** A label on the left and its value on the right. */
  row(label: string, value: string, opts: { bold?: boolean; color?: Rgb } = {}) {
    this.room(20);
    this.current.push({ kind: 'text', x: LEFT, y: this.y + 10, text: label, size: 10, color: GREY });
    this.current.push({ kind: 'text', x: RIGHT, y: this.y + 10, text: value, size: 10, bold: opts.bold, color: opts.color, align: 'right' });
    this.y += 20;
  }

  /** Table row: cells at fixed x positions (a negative x = right-aligned at -x). */
  cells(cells: { x: number; text: string }[], opts: { bold?: boolean; color?: Rgb; size?: number } = {}) {
    const size = opts.size ?? 9;
    this.room(size + 10);
    for (const c of cells) {
      this.current.push({ kind: 'text', x: Math.abs(c.x), y: this.y + size, text: c.text, size, bold: opts.bold, color: opts.color, align: c.x < 0 ? 'right' : 'left' });
    }
    this.y += size + 10;
  }

  done(title: string): Buffer {
    const total = this.pages.length;
    this.pages.forEach((ops, i) => ops.push({ kind: 'text', x: RIGHT, y: A4.height - 36, text: `Page ${i + 1} of ${total}`, size: 8, color: GREY, align: 'right' }));
    return renderPdf(this.pages, { title, author: 'PennyVault' });
  }
}

function header(title: string, sub: string, test: boolean) {
  return (ops: PdfOp[]): number => {
    ops.push({ kind: 'rect', x: 0, y: 0, w: A4.width, h: 6, fill: GREEN });
    ops.push({ kind: 'text', x: LEFT, y: 58, text: 'PennyVault', size: 20, bold: true, color: GREEN });
    ops.push({ kind: 'text', x: RIGHT, y: 52, text: title, size: 16, bold: true, color: DARK, align: 'right' });
    ops.push({ kind: 'text', x: RIGHT, y: 68, text: sub, size: 9, color: GREY, align: 'right' });
    if (test) ops.push({ kind: 'text', x: LEFT, y: 76, text: 'TEST MODE: no real money moved', size: 9, bold: true, color: RED });
    ops.push({ kind: 'line', x1: LEFT, y1: 90, x2: RIGHT, y2: 90, color: LINE });
    ops.push({ kind: 'text', x: LEFT, y: A4.height - 36, text: 'PennyVault runs installment payments for online stores. Payments are processed by Paystack.', size: 8, color: GREY });
    return 106;
  };
}

/** "Visa card ending 4081" from the cleaned Paystack answer kept on the payment. */
function paidWith(raw: unknown): string {
  const a = (raw as { authorization?: { card_type?: string | null; last4?: string } } | null)?.authorization;
  return a?.last4 ? cardLabel({ cardType: a.card_type ?? null, last4: a.last4 }) : '';
}

const KIND_TEXT = (kind: string, sequence: number | undefined, tenure: number) =>
  kind === 'PAYOFF' ? 'Paid off the plan (everything that was left)' : `Payment ${sequence ?? '?'} of ${tenure}`;

const STATUS_TEXT: Record<string, string> = {
  SUCCESS: 'Paid',
  PARTIALLY_REFUNDED: 'Paid, partly refunded',
  REFUNDED: 'Refunded',
  FAILED: 'Failed',
  PENDING: 'Waiting',
};

export async function receiptPdf(c: PortalScope, transactionId: string): Promise<{ file: Buffer; name: string }> {
  const t = await db.transaction.findFirst({
    where: {
      id: transactionId,
      customerId: { in: c.customerIds },
      kind: { in: ['FIRST_INSTALLMENT', 'INSTALLMENT', 'PAYOFF'] },
      status: { in: ['SUCCESS', 'PARTIALLY_REFUNDED', 'REFUNDED'] },
      needsReview: false,
    },
    include: { customer: true, merchant: true, installment: { select: { sequence: true } }, plan: true },
  });
  if (!t || !t.plan) throw notFound('Receipt');
  const terms = termsOf(t.plan.terms);
  const cur = terms.currency;
  const paidAt = t.paidAt ?? t.createdAt;

  const doc = new Pages(header('Receipt', `Reference ${t.paystackRef}`, t.mode === 'TEST'));
  doc.text(money(t.amountKobo, cur), { size: 24, bold: true, color: DARK, gap: 4 });
  doc.text(`paid to ${t.merchant.businessName} on ${day(paidAt)}`, { size: 11, color: GREY, gap: 14 });
  doc.row('Paid by', `${t.customer.firstName} ${t.customer.lastName} (${t.customer.email})`);
  doc.row('Store', t.merchant.businessName);
  doc.row('Item', t.plan.itemName);
  doc.row('Payment', KIND_TEXT(t.kind, t.installment?.sequence, t.plan.tenure));
  const card = paidWith(t.raw);
  if (card) doc.row('Paid with', card);
  doc.row('Paid on', `${day(paidAt)}, ${paidAt.toISOString().slice(11, 16)} UTC`);
  doc.row('Reference', t.paystackRef);
  doc.row('Status', STATUS_TEXT[t.status] ?? t.status, { bold: true, color: t.status === 'SUCCESS' ? GREEN : DARK });
  if (t.refundedKobo > 0n) doc.row('Refunded', money(t.refundedKobo, cur), { color: RED });
  doc.rule();
  doc.row('Amount', money(t.amountKobo, cur), { bold: true });
  doc.rule();
  doc.paragraph(
    `This payment went to ${t.merchant.businessName} through PennyVault, as part of your ${t.plan.tenure}-month installment plan for ${t.plan.itemName}. Questions about the item or a refund? Contact ${t.merchant.businessName} at ${t.merchant.supportEmail ?? t.merchant.email}.`,
    { color: GREY },
  );
  return { file: doc.done(`Receipt ${t.paystackRef}`), name: `receipt-${t.paystackRef}.pdf` };
}

export async function statementPdf(c: PortalScope, planId: string): Promise<{ file: Buffer; name: string }> {
  const p = await loadPortalPlan(c, planId);
  const terms = termsOf(p.terms);
  const cur = terms.currency;
  const txns = await db.transaction.findMany({
    where: { planId: p.id, kind: { in: ['FIRST_INSTALLMENT', 'INSTALLMENT', 'PAYOFF'] }, status: { not: 'PENDING' } },
    orderBy: { createdAt: 'asc' },
    include: { installment: { select: { sequence: true } } },
  });
  const paid = txns.filter((t) => ['SUCCESS', 'PARTIALLY_REFUNDED', 'REFUNDED'].includes(t.status) && !t.needsReview).reduce((n, t) => n + t.amountKobo - t.refundedKobo, 0n);
  const left = p.installments.filter((i) => ['UPCOMING', 'DUE', 'FAILED', 'OVERDUE'].includes(i.status)).reduce((n, i) => n + chargeFor(terms.quote, i.sequence, i.lateFeeKobo).chargeKobo, 0n);
  const status = p.status.charAt(0) + p.status.slice(1).toLowerCase().replace('_', ' ');

  const doc = new Pages(header('Plan statement', `Made on ${day(new Date())}`, p.mode === 'TEST'));
  doc.text(p.itemName, { size: 16, bold: true, color: DARK, gap: 4 });
  doc.text(`${p.merchant.businessName} · ${p.tenure}-month plan started ${day(p.createdAt)}`, { size: 10, color: GREY, gap: 14 });
  doc.row('Customer', `${p.customer.firstName} ${p.customer.lastName} (${p.customer.email})`);
  doc.row('Plan', p.id);
  doc.row('Status', status, { bold: true });
  doc.row('Plan total', money(terms.quote.customerTotalKobo, cur));
  doc.row('Paid so far', money(paid, cur), { bold: true, color: GREEN });
  doc.row('Left to pay', money(p.status === 'ACTIVE' || p.status === 'OVERDUE' || p.status === 'DEFAULTED' ? left : 0n, cur), { bold: true });

  doc.rule(12);
  doc.text('Payment schedule', { size: 12, bold: true, color: DARK, gap: 8 });
  const sched = [LEFT, LEFT + 40, LEFT + 190, -(RIGHT - 120), RIGHT - 100];
  doc.cells([{ x: sched[0], text: '#' }, { x: sched[1], text: 'Due' }, { x: sched[2], text: 'Status' }, { x: sched[3], text: 'Amount' }, { x: sched[4], text: 'Paid on' }], { bold: true, color: GREY });
  for (const i of p.installments) {
    doc.cells([
      { x: sched[0], text: String(i.sequence) },
      { x: sched[1], text: day(i.dueDate) },
      { x: sched[2], text: i.status.charAt(0) + i.status.slice(1).toLowerCase() },
      { x: sched[3], text: money(chargeFor(terms.quote, i.sequence, i.lateFeeKobo).chargeKobo, cur) },
      { x: sched[4], text: i.paidAt ? day(i.paidAt) : '' },
    ]);
  }

  doc.rule(12);
  doc.text('Payments', { size: 12, bold: true, color: DARK, gap: 8 });
  const cols = [LEFT, LEFT + 110, LEFT + 230, -(RIGHT - 110), RIGHT - 95];
  doc.cells([{ x: cols[0], text: 'Date' }, { x: cols[1], text: 'Payment' }, { x: cols[2], text: 'Reference' }, { x: cols[3], text: 'Amount' }, { x: cols[4], text: 'Status' }], { bold: true, color: GREY });
  if (!txns.length) doc.text('No payments yet.', { size: 9, color: GREY });
  for (const t of txns) {
    doc.cells([
      { x: cols[0], text: day(t.paidAt ?? t.createdAt) },
      { x: cols[1], text: t.kind === 'PAYOFF' ? 'Payoff' : `Payment ${t.installment?.sequence ?? '?'}` },
      { x: cols[2], text: t.paystackRef },
      { x: cols[3], text: money(t.amountKobo, cur) },
      { x: cols[4], text: t.needsReview ? 'Being checked' : (STATUS_TEXT[t.status] ?? t.status) },
    ]);
  }
  doc.rule(12);
  doc.paragraph(`Questions about this plan? Contact ${p.merchant.businessName} at ${p.merchant.supportEmail ?? p.merchant.email}.`, { color: GREY });
  return { file: doc.done(`Statement ${p.itemName}`), name: `statement-${p.id}.pdf` };
}
```
