# backend/src/services/agreement.ts

Copy this file to `project/backend/src/services/agreement.ts`. 176 lines. Generated from the real code: do not edit here.

```ts
/*
 * The installment agreement a buyer accepts at checkout.
 *
 * Built from: PennyVault's standard terms (versioned below) + the exact plan the buyer chose +
 * the store's rules (late fee, grace period, item release, early payoff) + the store's own extra
 * terms, shown word for word. The checkout stores the version and a SHA-256 hash of the exact
 * text with the plan, so we can always prove what was agreed (master spec §19.7).
 *
 * Change the wording → bump AGREEMENT_VERSION. Pure: no I/O.
 *
 * Not legal advice: a Nigerian lawyer must review this text before live mode (master spec §19).
 */

import { createHash } from 'node:crypto';
import { formatBps, formatLongDate, formatMoney, listDays } from '../lib/format';
import type { Quote } from './quote';

export const AGREEMENT_VERSION = '2026-12-16.1';

export interface AgreementStore {
  businessName: string;
  supportEmail: string | null;
  email: string;
}

export interface AgreementRules {
  graceDays: number;
  lateFeeKobo: bigint;
  earlyPayoffDiscountBps: number;
  releasePolicy: 'ON_FIRST_PAYMENT' | 'ON_FULL_PAYMENT' | 'MERCHANT_DECIDES';
  retryDays: number[];
  reminderDaysBefore: number[];
  termsText: string | null;
  /** what the store does when a plan defaults (PlanRules.defaultAction); older callers: keep charging */
  defaultAction?: 'KEEP_CHARGING' | 'STOP_CHARGING' | 'COLLECTIONS' | 'WRITE_OFF';
}

export interface AgreementInput {
  store: AgreementStore;
  rules: AgreementRules;
  itemName: string;
  quote: Quote;
  /** shown on the merchant's preview so nobody mistakes sample numbers for a real plan */
  sample?: boolean;
}

export interface AgreementSection {
  heading: string;
  paragraphs: string[];
  /** schedule rows: [date, amount] */
  table?: [string, string][];
}

export interface Agreement {
  version: string;
  title: string;
  sections: AgreementSection[];
  /** checkbox wording */
  consent: string;
  /** the whole agreement as plain text (what the hash covers) */
  text: string;
  hash: string;
}

export const PENNYVAULT_SUPPORT = 'support@pennyvault.com';

export function buildAgreement(input: AgreementInput): Agreement {
  const { store, rules, quote: q, itemName } = input;
  const m = (v: bigint) => formatMoney(v, q.currency);
  const shop = store.businessName;
  const contact = store.supportEmail || store.email;
  const later = q.schedule.slice(1);

  const sections: AgreementSection[] = [];

  sections.push({
    heading: '1. Who this agreement is with',
    paragraphs: [
      `You are buying "${itemName}" from ${shop} ("the store") and paying for it in ${q.tenure} installments. This installment plan is offered to you by the store.`,
      `PennyVault provides the payment service: it shows you this plan, collects your payments through Paystack on the store's behalf and sends you reminders. PennyVault is not the seller of the item and is not lending you money.`,
    ],
  });

  const plan: string[] = [`Item price: ${m(q.priceKobo)}.`];
  if (q.markupKobo > 0n) plan.push(`Cost of paying over ${q.tenure} months: ${m(q.markupKobo)} (${formatBps(q.markupBps)} of the price), set by the store.`);
  else plan.push(`The store charges nothing extra for paying over ${q.tenure} months.`);
  if (q.convenienceFeeKobo > 0n) plan.push(`PennyVault service fee: ${m(q.convenienceFeeKobo)} in total, included in each payment below.`);
  plan.push(`Total you will pay: ${m(q.customerTotalKobo)}.`);
  plan.push(`You pay ${m(q.firstChargeKobo)} today${later.length ? `, then ${later.length} more payment${later.length === 1 ? '' : 's'} on these dates:` : '.'}`);
  sections.push({
    heading: '2. Your payment plan',
    paragraphs: plan,
    table: q.schedule.map((l, i) => [i === 0 ? 'Today' : formatLongDate(l.dueDate), m(l.chargeKobo)]),
  });

  const auto = [
    `You allow the store, through PennyVault and Paystack, to charge the card or bank account you pay with today for each remaining installment on its due date, for the amounts shown above.`,
  ];
  if (rules.reminderDaysBefore.length) auto.push(`We will remind you by email ${listDays(rules.reminderDaysBefore)} before each payment.`);
  if (rules.retryDays.length) auto.push(`If a payment fails, we will try again ${listDays(rules.retryDays)} after the due date and let you know each time.`);
  auto.push(`You can pay an installment yourself before its due date, or change the card used, from your PennyVault account at any time. Card details are held by Paystack; neither PennyVault nor the store sees your full card number.`);
  sections.push({ heading: '3. Automatic payments', paragraphs: auto });

  const late: string[] = [];
  if (rules.lateFeeKobo > 0n) late.push(`If an installment is not paid by its due date, a late fee of ${m(rules.lateFeeKobo)} is added to that installment (once per installment).`);
  else late.push(`The store does not charge late fees.`);
  late.push(
    rules.graceDays > 0
      ? `If a payment is still unpaid ${rules.graceDays} days after its due date, the plan is in default. The store may then cancel the plan and handle the money you have paid as described in section 7.`
      : `If a payment is not made on its due date, the plan is in default. The store may then cancel the plan and handle the money you have paid as described in section 7.`,
  );
  if (rules.defaultAction === 'STOP_CHARGING' || rules.defaultAction === 'COLLECTIONS') {
    late.push(`Once the plan is in default, automatic payments stop. You still owe what is unpaid and can pay it from your PennyVault account.`);
  }
  if (rules.defaultAction === 'COLLECTIONS') {
    late.push(`If the plan is in default, the store may pass your name, contact details, the item and the amount you still owe to a debt collection agency it works with, to recover what is unpaid.`);
  }
  late.push(`If you are having trouble paying, contact the store as early as you can at ${contact}.`);
  sections.push({ heading: '4. Late or missed payments', paragraphs: late });

  const release: Record<AgreementRules['releasePolicy'], string> = {
    ON_FIRST_PAYMENT: `You get the item after your first payment today. You still owe the remaining installments.`,
    ON_FULL_PAYMENT: `The store keeps the item for you and gives it to you once every installment has been paid.`,
    MERCHANT_DECIDES: `The store will tell you when you can collect the item: it may be after your first payment or only after the last one. Ask the store at ${contact} if you are not sure before you pay.`,
  };
  sections.push({ heading: '5. When you get the item', paragraphs: [release[rules.releasePolicy]] });

  sections.push({
    heading: '6. Paying early',
    paragraphs: [
      rules.earlyPayoffDiscountBps > 0
        ? `You can pay everything that is left at any time from your PennyVault account, and the store takes ${formatBps(rules.earlyPayoffDiscountBps)} off the remaining balance when you do.`
        : `You can pay everything that is left at any time from your PennyVault account, at no extra cost.`,
    ],
  });

  sections.push({
    heading: '7. Cancelling, refunds and complaints',
    paragraphs: [
      `Returns, refunds and cancelling the purchase are handled by the store${rules.termsText?.trim() ? ' (see section 9)' : ''}. Contact the store first at ${contact}.`,
      `If the store cancels or refunds your plan, no further payments will be taken. For problems with a payment or with PennyVault itself, write to ${PENNYVAULT_SUPPORT}.`,
    ],
  });

  sections.push({
    heading: '8. Your information',
    paragraphs: [
      `PennyVault shares your name, email address, phone number and payment status with the store so it can manage your plan and give you the item. We use your details only to run this plan and to send you messages about it, as described in the PennyVault privacy policy.`,
    ],
  });

  if (rules.termsText?.trim()) {
    sections.push({ heading: `9. ${shop}'s own terms`, paragraphs: rules.termsText.trim().split(/\n\s*\n/).map((p) => p.trim()) });
  }

  const consent = `I agree to this installment plan with ${shop}, and I allow automatic payments of the amounts and on the dates in my payment schedule.`;
  const title = `Installment agreement: ${itemName}`;
  const text = renderText(title, sections, consent, input.sample === true);
  return { version: AGREEMENT_VERSION, title, sections, consent, text, hash: hashAgreement(text) };
}

function renderText(title: string, sections: AgreementSection[], consent: string, sample: boolean): string {
  const lines = [title, `Version ${AGREEMENT_VERSION}`];
  if (sample) lines.push('SAMPLE: example numbers only');
  for (const s of sections) {
    lines.push('', s.heading, ...s.paragraphs);
    if (s.table) for (const [a, b] of s.table) lines.push(`  ${a}: ${b}`);
  }
  lines.push('', consent);
  return lines.join('\n');
}

export function hashAgreement(text: string): string {
  return createHash('sha256').update(`${AGREEMENT_VERSION}\n${text}`, 'utf8').digest('hex');
}
```
