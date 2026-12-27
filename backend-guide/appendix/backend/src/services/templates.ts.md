# backend/src/services/templates.ts

Copy this file to `project/backend/src/services/templates.ts`. 653 lines. Generated from the real code: do not edit here.

```ts
// Every email PennyVault sends. Values are always HTML-escaped. Missing optional lines
// (undefined) are left out. Customer emails about a plan have a button that signs the buyer in to
// the customer portal on that plan (a 7-day sign-in link), where they pay, pay off or change card.

export type TemplateData = Record<string, string>;
export interface Rendered {
  subject: string;
  html: string;
  text: string;
}

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);

const MERCHANT_FOOTER = 'PennyVault is a Harlero Systems product. You received this because of your PennyVault account.';
const BUYER_FOOTER = 'PennyVault runs installment payments for online stores. You received this because this email was entered at a checkout.';
const AFFILIATE_FOOTER = 'PennyVault runs partner programs for online stores. You received this because this email was used to join, or was invited to, a store\'s partner program.';

function email(subject: string, paragraphs: (string | undefined)[], cta?: { label: string; url: string }, footer = MERCHANT_FOOTER): Rendered {
  const lines = paragraphs.filter((p): p is string => Boolean(p && p.trim()));
  const html = `<!doctype html><html><body style="margin:0;background:#f4f7f6;font-family:Arial,Helvetica,sans-serif;color:#103C3B">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:12px;padding:32px">
<tr><td style="font-size:20px;font-weight:bold;padding:8px 0 16px;color:#0E8F62">PennyVault</td></tr>
${lines.map((p) => `<tr><td style="font-size:15px;line-height:1.6;padding:0 0 12px">${esc(p)}</td></tr>`).join('\n')}
${
  cta
    ? `<tr><td style="padding:12px 0 20px"><a href="${esc(cta.url)}" style="background:#0E8F62;color:#ffffff;text-decoration:none;padding:12px 22px;border-radius:8px;font-weight:bold;display:inline-block">${esc(cta.label)}</a></td></tr>`
    : ''
}
<tr><td style="font-size:12px;color:#6b7c7b;padding-top:16px;border-top:1px solid #e6eeec">${esc(footer)}</td></tr>
</table></td></tr></table></body></html>`;
  const text = [...lines, cta ? `${cta.label}: ${cta.url}` : undefined].filter(Boolean).join('\n\n');
  return { subject, html, text };
}

export const templates = {
  merchant_verify_email: (d: TemplateData) =>
    email(
      'Confirm your email for PennyVault',
      [`Hi ${d.name},`, `Welcome to PennyVault. Please confirm ${d.email} to finish setting up ${d.businessName}.`],
      { label: 'Confirm email', url: d.link },
    ),

  merchant_reset_password: (d: TemplateData) =>
    email(
      'Reset your PennyVault password',
      [
        `Hi ${d.name},`,
        'Someone (hopefully you) asked to reset your password. The link works for 1 hour.',
        "If this wasn't you, ignore this email. Your password won't change.",
      ],
      { label: 'Reset password', url: d.link },
    ),

  merchant_invite: (d: TemplateData) =>
    email(
      `${d.inviterName} invited you to ${d.businessName} on PennyVault`,
      [`Hi ${d.name},`, `You've been invited to join ${d.businessName} as ${d.role}. The invite expires in 7 days.`],
      { label: 'Accept invite', url: d.link },
    ),

  customer_otp: (d: TemplateData) =>
    email(
      `${d.code} is your PennyVault code`,
      [
        `Hi ${d.name},`,
        `Use this code to confirm your installment plan with ${d.store}:`,
        d.code,
        'It expires in 10 minutes. Never share it with anyone, including the store.',
        "If you didn't start a checkout, ignore this email.",
      ],
      undefined,
      BUYER_FOOTER,
    ),

  // Sign in to the customer portal (/account) with an emailed code.
  customer_portal_code: (d: TemplateData) =>
    email(
      `${d.code} is your PennyVault sign-in code`,
      [
        `Hi ${d.name},`,
        'Use this code to sign in and manage your installment plans:',
        d.code,
        'It expires in 10 minutes. Never share it with anyone, including a store.',
        "If you didn't try to sign in, ignore this email: nobody can sign in without the code.",
      ],
      undefined,
      BUYER_FOOTER,
    ),

  // data.schedule: one payment per line, "13 January 2027: ₦143,000"
  customer_plan_created: (d: TemplateData) =>
    email(
      `Your ${d.tenure}-month plan for ${d.item} is set up`,
      [
        `Hi ${d.name},`,
        `Your installment plan with ${d.store} for ${d.item} is active. You will pay ${d.total} in ${d.tenure} payments.`,
        'Your payment dates:',
        ...d.schedule.split('\n'),
        d.card ? `We will charge your ${d.card} automatically on each date, and email you before each payment.` : undefined,
        d.release,
        `Questions about the item or a refund? Contact ${d.store} at ${d.contact}.`,
      ],
      d.link ? { label: 'Manage your plan', url: d.link } : undefined,
      BUYER_FOOTER,
    ),

  customer_payment_receipt: (d: TemplateData) =>
    email(
      `Receipt: ${d.amount} paid to ${d.store}`,
      [
        `Hi ${d.name},`,
        `We received your payment of ${d.amount} for ${d.item} (payment ${d.sequence} of ${d.tenure}).`,
        `Paid on ${d.date}${d.card ? ` with your ${d.card}` : ''}${d.method ? ` (${d.method})` : ''}. Reference: ${d.reference}.`,
        d.last === 'yes' ? 'That was your last payment. Thank you!' : `Left to pay: ${d.remaining}. Next payment: ${d.next}.`,
        d.link ? 'Your receipts are in your PennyVault account, where you can also pay early or pay off the plan.' : undefined,
      ],
      d.link ? { label: 'View your plan', url: d.link } : undefined,
      BUYER_FOOTER,
    ),

  // Before a due date (automatic, or the store's "Send reminder"), and on the day when there's no autopay.
  customer_payment_reminder: (d: TemplateData) =>
    email(
      `Reminder: ${d.amount} due ${d.when} for ${d.item}`,
      [
        `Hi ${d.name},`,
        `This is a reminder from ${d.store} about your installment plan for ${d.item}.`,
        d.overdue === 'yes'
          ? `Payment ${d.sequence} of ${d.tenure} (${d.amount}) was due on ${d.date} and hasn't been paid yet.`
          : `Payment ${d.sequence} of ${d.tenure} (${d.amount}) is due on ${d.date}.`,
        d.card ? `We will charge your ${d.card} automatically. Please make sure it has enough money.` : undefined,
        `Left to pay on this plan: ${d.remaining}.`,
        `Questions? Contact ${d.store} at ${d.contact}.`,
      ],
      d.link ? (d.card ? { label: 'Manage your plan', url: d.link } : { label: `Pay ${d.amount}`, url: d.link }) : undefined,
      BUYER_FOOTER,
    ),

  customer_payment_overdue: (d: TemplateData) =>
    email(
      `Overdue: ${d.amount} for ${d.item}`,
      [
        `Hi ${d.name},`,
        `Payment ${d.sequence} of ${d.tenure} for ${d.item} (${d.amount}) was due on ${d.date}, ${d.days} ago, and hasn't been paid yet.`,
        d.lateFee ? `${d.store} adds a late fee of ${d.lateFee}, included in the amount above.` : undefined,
        'Please pay as soon as you can using the button below.',
        `Left to pay on this plan: ${d.remaining}.`,
        `Having trouble paying? Talk to ${d.store} at ${d.contact}.`,
      ],
      { label: `Pay ${d.amount}`, url: d.link },
      BUYER_FOOTER,
    ),

  customer_charge_failed: (d: TemplateData) =>
    email(
      `Your payment of ${d.amount} didn't go through`,
      [
        `Hi ${d.name},`,
        `We tried to charge your ${d.card} ${d.amount} for payment ${d.sequence} of ${d.tenure} (${d.item}, ${d.store}), but it didn't go through: ${d.reason}.`,
        d.retry ? `We will try the card again on ${d.retry}. You can also pay now with any card.` : 'Please pay now with any card.',
        `Questions? Contact ${d.store} at ${d.contact}.`,
      ],
      { label: `Pay ${d.amount}`, url: d.link },
      BUYER_FOOTER,
    ),

  customer_plan_completed: (d: TemplateData) =>
    email(
      `Paid in full: ${d.item}`,
      [
        `Hi ${d.name},`,
        d.payoff
          ? `Your plan for ${d.item} with ${d.store} is paid off (${d.total} in total). Thank you!`
          : `You have made every payment on your plan for ${d.item} with ${d.store} (${d.total} in total). Thank you!`,
        d.payoff || undefined,
        'Your card will not be charged again for this plan.',
        d.release,
        `Questions? Contact ${d.store} at ${d.contact}.`,
      ],
      d.link ? { label: 'View your receipts', url: d.link } : undefined,
      BUYER_FOOTER,
    ),

  customer_card_expiring: (d: TemplateData) =>
    email(
      `Your card for ${d.item} expires before your plan ends`,
      [
        `Hi ${d.name},`,
        `Your ${d.card} expires at the end of ${d.expiry}, but your plan with ${d.store} for ${d.item} runs until ${d.last}.`,
        'Payments after the card expires will fail. Change the card for your automatic payments before then, using the button below.',
        `Questions? Contact ${d.store} at ${d.contact}.`,
      ],
      { label: 'Change your card', url: d.link },
      BUYER_FOOTER,
    ),

  // The buyer saved a new card for the automatic payments in the portal.
  customer_card_changed: (d: TemplateData) =>
    email(
      `Your card for ${d.item} was changed`,
      [
        `Hi ${d.name},`,
        `Your automatic payments for ${d.item} with ${d.store} will now be taken from your ${d.card}.`,
        'A small check payment was made on the card and refunded straight away; your bank may show both for a few days.',
        "If you didn't do this, sign in with the button below and contact " + d.store + ' at ' + d.contact + ' at once.',
      ],
      { label: 'View your plan', url: d.link },
      BUYER_FOOTER,
    ),

  customer_plan_cancelled: (d: TemplateData) =>
    email(
      `Your installment plan for ${d.item} was cancelled`,
      [
        `Hi ${d.name},`,
        `${d.store} cancelled your installment plan for ${d.item}. You won't be charged again for this plan.`,
        d.reason ? `Reason given by the store: ${d.reason}` : undefined,
        d.refund
          ? `${d.store} is refunding ${d.refund} to your card. Refunds usually reach your account within 5 to 10 working days.`
          : `No refund was issued with this cancellation. You paid ${d.paid} on this plan.`,
        `Questions? Contact ${d.store} at ${d.contact}.`,
      ],
      undefined,
      BUYER_FOOTER,
    ),

  merchant_new_plan: (d: TemplateData) =>
    email(
      `${d.test ? '[TEST] ' : ''}New installment plan: ${d.item}`,
      [
        `Hi ${d.store},`,
        `${d.customer} (${d.customerEmail}) started a ${d.tenure}-month plan for ${d.item}. Plan total: ${d.total}.`,
        `The first payment of ${d.first} is paid and goes to your bank account through Paystack.`,
        d.release,
        d.test ? 'This is a test-mode plan: no real money moved.' : undefined,
      ],
      { label: 'View plans', url: d.link },
    ),

  merchant_plan_overdue: (d: TemplateData) =>
    email(
      `${d.test ? '[TEST] ' : ''}Payment overdue: ${d.customer}, ${d.item}`,
      [
        `Hi ${d.store},`,
        `${d.customer} (${d.customerEmail}) has not paid payment ${d.sequence} of ${d.tenure} (${d.amount}) for ${d.item}, due on ${d.date}.`,
        `We keep reminding them and trying their card. If it is still unpaid ${d.grace} days after the due date, the plan is marked defaulted and we tell you.`,
        d.test ? 'This is a test-mode plan: no real money moved.' : undefined,
      ],
      { label: 'Open the plan', url: d.link },
    ),

  merchant_plan_defaulted: (d: TemplateData) =>
    email(
      `${d.test ? '[TEST] ' : ''}Plan defaulted: ${d.customer}, ${d.item}`,
      [
        `Hi ${d.store},`,
        `${d.customer} (${d.customerEmail}) is ${d.days} days late on their plan for ${d.item}, past your ${d.grace}-day grace period. Still unpaid: ${d.owed}.`,
        d.action ||
          'We keep reminding them, and the plan goes back to active if they catch up. You can contact them, or cancel the plan from your dashboard.',
        d.test ? 'This is a test-mode plan: no real money moved.' : undefined,
      ],
      { label: 'Open the plan', url: d.link },
    ),

  merchant_plan_completed: (d: TemplateData) =>
    email(
      `${d.test ? '[TEST] ' : ''}Paid in full: ${d.customer}, ${d.item}`,
      [
        `Hi ${d.store},`,
        `${d.customer} made every payment on their plan for ${d.item} (${d.total}).`,
        d.payoff || undefined,
        d.release,
        d.test ? 'This is a test-mode plan: no real money moved.' : undefined,
      ],
      { label: 'Open the plan', url: d.link },
    ),

  merchant_refund_failed: (d: TemplateData) =>
    email(
      `${d.test ? '[TEST] ' : ''}A refund of ${d.amount} failed`,
      [
        `Hi ${d.store},`,
        `Paystack could not complete the refund of ${d.amount} to ${d.customer} (payment ${d.reference}).`,
        'The money was not sent back, so the payment shows as not refunded again in your dashboard. Please contact the customer, then refund them another way or try again.',
        d.test ? 'This is a test-mode plan: no real money moved.' : undefined,
      ],
      { label: 'Open the plan', url: d.link },
    ),

  // PennyVault staff refunded one payment from the staff console.
  customer_refund: (d: TemplateData) =>
    email(
      `Refund: ${d.amount} from ${d.store}`,
      [
        `Hi ${d.name},`,
        `We started a refund of ${d.amount} for ${d.item} at ${d.store}. Reference: ${d.reference}.`,
        'It goes back to the card you paid with. Banks usually show it within 5 to 10 working days.',
      ],
      undefined,
      BUYER_FOOTER,
    ),

  // ---------------------------------------------------------------- review and live mode

  merchant_review_approved: (d: TemplateData) =>
    email(
      `${d.store} is approved for live payments`,
      [
        `Hi ${d.name},`,
        `Good news: PennyVault approved ${d.store}. Live mode is now on for your account.`,
        'Next: open your dashboard, switch to Live, create your live keys (Settings → Integration), then swap the test key in your script tag for the live one. Real payments start as soon as the live key is on your website.',
        d.fee,
      ],
      { label: 'Open your dashboard', url: d.link },
    ),

  merchant_review_rejected: (d: TemplateData) =>
    email(
      `${d.store} needs a few changes before going live`,
      [
        `Hi ${d.name},`,
        `We reviewed ${d.store} and can't turn on live payments yet. Here is what to change:`,
        d.reason,
        'Make the changes, then submit again from the Get started list on your dashboard. Test mode keeps working in the meantime.',
      ],
      { label: 'Open your dashboard', url: d.link },
    ),

  merchant_suspended: (d: TemplateData) =>
    email(
      `${d.store} has been suspended on PennyVault`,
      [
        `Hi ${d.name},`,
        `We suspended ${d.store}. While it is suspended, the installments button, checkout and the API stop taking new plans, and the dashboard is closed.`,
        d.reason ? `Reason: ${d.reason}` : undefined,
        'Existing customer plans keep running, so buyers can finish paying. Reply to this email or contact support to resolve it.',
      ],
    ),

  merchant_reactivated: (d: TemplateData) =>
    email(`${d.store} is active again on PennyVault`, [`Hi ${d.name},`, `We lifted the suspension on ${d.store}. Your dashboard and checkout work again.`], {
      label: 'Open your dashboard',
      url: d.link,
    }),

  // PennyVault support changed something about the person's sign-in (2FA turned off, signed out...).
  merchant_security_notice: (d: TemplateData) =>
    email(
      'A change to your PennyVault sign-in',
      [`Hi ${d.name},`, d.what, 'If you did not ask PennyVault support for this, reply to this email straight away.'],
      d.link ? { label: 'Open PennyVault', url: d.link } : undefined,
    ),

  // A store's defaulted plan, handed to the debt collection agency the store works with
  // (PlanRules.collectionsEmail). Test plans go to the store itself (d.test explains).
  collections_handover: (d: TemplateData) =>
    email(
      `${d.test ? '[TEST] ' : ''}Debt referral from ${d.store}: ${d.customer}, ${d.owed}`,
      [
        d.test,
        `${d.store} asks you to recover an unpaid installment plan. The buyer is in default (more than the store's grace period late).`,
        `Buyer: ${d.customer}. Email: ${d.customerEmail}. Phone: ${d.customerPhone}.`,
        `Item: ${d.item}. Still owed: ${d.owed}. Already paid: ${d.paid}.${d.since ? ` Oldest unpaid payment: ${d.since} late.` : ''}`,
        `Reference: ${d.reference}.`,
        d.note ? `Note from the store: ${d.note}` : undefined,
        `Contact ${d.store} at ${d.storeContact}${d.storePhone ? ` or ${d.storePhone}` : ''} for the agreement and payment history. Automatic card charges on this plan have stopped.`,
      ],
    ),

  // ---------------------------------------------------------------- affiliates (people who sell for a store)

  affiliate_join_code: (d: TemplateData) =>
    email(
      `${d.code} is your code to join ${d.program}`,
      [`Use this code to confirm your email and finish joining ${d.store}'s partner program:`, d.code, 'It expires in 10 minutes.', "If you didn't ask to join, ignore this email."],
      undefined,
      AFFILIATE_FOOTER,
    ),

  affiliate_applied: (d: TemplateData) =>
    email(
      `We got your application to ${d.program}`,
      [`Hi ${d.name},`, `Thanks for applying to promote ${d.store}. The store reviews each application and we'll email you as soon as they decide.`],
      undefined,
      AFFILIATE_FOOTER,
    ),

  affiliate_approved: (d: TemplateData) =>
    email(
      `You're in: welcome to ${d.program}`,
      [
        `Hi ${d.name},`,
        `${d.store} has approved you as a partner. You earn ${d.commission}.`,
        d.upline ? `You also earn ${d.upline}.` : undefined,
        `Your code is ${d.code}.`,
        d.link ? `Share this link. Sales from it are credited to you: ${d.link}` : undefined,
        d.recruit ? `Invite other people to sell with you using your recruit link: ${d.recruit}` : undefined,
        'Only real sales earn commission. Sales that are refunded are taken off.',
        d.portal ? 'Sign in to your partner account with this email any time to see your links, sales and earnings, and to add the bank account you want to be paid into.' : undefined,
      ],
      d.portal ? { label: 'Open my partner account', url: d.portal } : undefined,
      AFFILIATE_FOOTER,
    ),

  affiliate_status: (d: TemplateData) =>
    email(
      d.change === 'reject' ? `Your application to ${d.program}` : d.change === 'resume' ? `You're active again in ${d.program}` : `Your place in ${d.program} has changed`,
      [
        `Hi ${d.name},`,
        d.change === 'reject'
          ? `Thanks for applying to promote ${d.store}. They aren't taking you on this time.`
          : d.change === 'pause'
            ? `${d.store} has paused your partnership. Sales from your link won't earn commission while you're paused. Money you already earned is still yours.`
            : d.change === 'resume'
              ? `${d.store} has made you active again. Sales from your link earn commission from now on.`
              : `${d.store} has ended your partnership. Sales from your link no longer earn commission. Money you already earned is still paid as normal.`,
        d.change === 'reject' ? undefined : `Questions? Reply to ${d.store} directly.`,
      ],
      undefined,
      AFFILIATE_FOOTER,
    ),

  affiliate_invite: (d: TemplateData) =>
    email(
      `${d.store} invites you to ${d.program}`,
      [
        d.name ? `Hi ${d.name},` : 'Hi,',
        `${d.store} would like you to promote their business and earn commission on the sales you bring.`,
        d.commission ? `You earn ${d.commission}.` : undefined,
        'Open the link to join. You are approved as soon as you confirm your email. The link works for 14 days.',
      ],
      { label: 'Join the program', url: d.link },
      AFFILIATE_FOOTER,
    ),

  affiliate_new_recruit: (d: TemplateData) =>
    email(
      `${d.recruit} joined your team`,
      [`Hi ${d.name},`, `${d.recruit} joined ${d.store}'s partner program with your recruit link. You earn on their sales as set by the store.`],
      undefined,
      AFFILIATE_FOOTER,
    ),

  partner_portal_code: (d: TemplateData) =>
    email(
      `${d.code} is your PennyVault partner sign-in code`,
      [`Hi ${d.name},`, 'Use this code to sign in to your partner account and see your links, sales and earnings:', d.code, 'It expires in 10 minutes.', "If you didn't try to sign in, ignore this email."],
      undefined,
      AFFILIATE_FOOTER,
    ),

  partner_bank_code: (d: TemplateData) =>
    email(
      `${d.code} is your code to change your bank details`,
      [
        `Hi ${d.name},`,
        'Someone signed in to your partner account asked to change the bank account your commission is paid into. Use this code to confirm it was you:',
        d.code,
        'It expires in 10 minutes.',
        "If this wasn't you, don't share the code with anyone. Nothing changes without it.",
      ],
      undefined,
      AFFILIATE_FOOTER,
    ),

  partner_bank_changed: (d: TemplateData) =>
    email(
      'Your payout bank account was changed',
      [
        `Hi ${d.name},`,
        `Your commission from ${d.stores} will now be paid into ${d.account}.`,
        "If you didn't make this change, sign in to your partner account and change it back, and tell the store at once.",
      ],
      d.link ? { label: 'Open my partner account', url: d.link } : undefined,
      AFFILIATE_FOOTER,
    ),

  affiliate_paid: (d: TemplateData) =>
    email(
      `${d.store} paid you ${d.amount}`,
      [
        `Hi ${d.name},`,
        `${d.store} has paid you ${d.amount} in commission${d.account ? `, into ${d.account}` : ''}.`,
        d.tax ? `You earned ${d.earned}; ${d.store} kept back ${d.tax} as withholding tax, which it pays to the tax office for you.` : undefined,
        d.method === 'MANUAL' ? 'The store paid this from its own bank, so it may take a day to show in your account.' : 'It usually reaches your account within minutes.',
        d.test ? 'This is a test payout: no real money was moved.' : undefined,
      ],
      d.link ? { label: 'See my payouts', url: d.link } : undefined,
      AFFILIATE_FOOTER,
    ),

  affiliate_payout_failed: (d: TemplateData) =>
    email(
      `We couldn't pay your commission from ${d.store}`,
      [
        `Hi ${d.name},`,
        `${d.store} tried to send you ${d.amount}, but the bank transfer failed${d.reason ? ` (${d.reason})` : ''}.`,
        'Check your bank details in your partner account. The money is still yours and goes into the next payout.',
      ],
      d.link ? { label: 'Check my bank details', url: d.link } : undefined,
      AFFILIATE_FOOTER,
    ),

  merchant_affiliate_payout_ready: (d: TemplateData) =>
    email(
      `Affiliate payout ready to review: ${d.total}`,
      [
        `${d.people} ${d.people === '1' ? 'partner is' : 'partners are'} owed ${d.total} in commission${d.test ? ' (test mode)' : ''}.`,
        'Check the list, take anyone off if you need to, then pay with Paystack or mark it as paid after paying from your bank.',
        d.noBank ? `${d.noBank} more ${d.noBank === '1' ? 'partner has' : 'partners have'} money waiting but no bank details yet. We've reminded them in their partner account.` : undefined,
      ],
      { label: 'Review payout', url: d.link },
    ),

  merchant_affiliate_payout_done: (d: TemplateData) =>
    email(
      d.failed === '0' ? `Affiliate payout sent: ${d.paid}` : `Affiliate payout: ${d.failed} ${d.failed === '1' ? 'transfer' : 'transfers'} failed`,
      [
        `${d.paid} reached ${d.paidCount} ${d.paidCount === '1' ? 'partner' : 'partners'}.`,
        d.failed !== '0' ? `${d.failed} ${d.failed === '1' ? 'transfer' : 'transfers'} failed (${d.failedTotal}). That money is back in their balance and goes into the next payout; we've asked them to check their bank details.` : undefined,
      ],
      { label: 'Open payout', url: d.link },
    ),

  merchant_billing_trial_started: (d: TemplateData) =>
    email(
      d.days === '0' ? 'Your Affiliates subscription has started' : `Your ${d.days}-day free trial of PennyVault Affiliates has started`,
      [
        d.days === '0'
          ? `PennyVault Affiliates is now ${d.price} a month. Add a card so your partner program keeps crediting sales.`
          : `Affiliates is free until ${d.ends}. After that it is ${d.price} a month, charged to a card you save with us.`,
        'Add a card any time before then. We check it with a small charge that we refund straight away.',
      ],
      { label: 'Add a card', url: d.link },
    ),

  merchant_billing_trial_ending: (d: TemplateData) =>
    email(
      `Your Affiliates trial ends on ${d.ends}`,
      [
        `Your free trial of PennyVault Affiliates ends on ${d.ends}. After that it is ${d.price} a month.`,
        "You haven't added a card yet. Add one now so your partner program keeps crediting sales without a break.",
      ],
      { label: 'Add a card', url: d.link },
    ),

  merchant_billing_receipt: (d: TemplateData) =>
    email(
      `Receipt: PennyVault Affiliates, ${d.amount}`,
      [
        `We received ${d.amount} for PennyVault Affiliates, ${d.from} to ${d.to}.`,
        `Paid on ${d.paidOn} with ${d.card}. Reference: ${d.reference}.`,
        'Your past receipts are in Settings → Billing.',
      ],
      { label: 'View billing', url: d.link },
    ),

  merchant_billing_failed: (d: TemplateData) =>
    email(
      'Action needed: your Affiliates subscription is unpaid',
      [
        d.reason,
        `Pay ${d.price} by ${d.until} to keep your partner program running. After that, new live sales aren't credited to your partners until you pay (links keep counting clicks).`,
      ],
      { label: 'Pay now', url: d.link },
    ),

  merchant_billing_paused: (d: TemplateData) =>
    email(
      'Affiliates is paused: new sales are not being credited',
      [
        "Your Affiliates subscription is still unpaid, so new live sales aren't being credited to your partners. Their links still count clicks, and test mode keeps working.",
        `Pay ${d.price} to turn it back on straight away.`,
      ],
      { label: 'Pay now', url: d.link },
    ),

  merchant_affiliate_applied: (d: TemplateData) =>
    email(
      d.joined ? `New partner: ${d.name}` : `New partner application: ${d.name}`,
      [
        d.joined ? `${d.name} (${d.email}) joined your partner program.` : `${d.name} (${d.email}) applied to join your partner program. Approve or reject them on the Affiliates page.`,
        d.promote ? `Where they'll promote you: ${d.promote}` : undefined,
        d.recruiter ? `Recruited by ${d.recruiter}.` : undefined,
      ],
      { label: 'Open Affiliates', url: d.link },
    ),

  // ---------------------------------------------------------------- to the PennyVault team (OPS_EMAIL)

  admin_invite: (d: TemplateData) =>
    email(
      'Set up your PennyVault staff account',
      [
        `Hi ${d.name},`,
        `${d.inviter} gave you a PennyVault staff account (${d.role}).`,
        'Open the link to choose a password and connect an authenticator app. It works once, for 72 hours.',
      ],
      { label: 'Set up my account', url: d.link },
    ),

  ops_review_request: (d: TemplateData) =>
    email(
      `Review request: ${d.store}`,
      [`${d.store} (${d.email}) submitted their business for live mode.`, `Industry: ${d.industry}. Website: ${d.domains}.`],
      { label: 'Open in the admin console', url: d.link },
    ),

  ops_alert: (d: TemplateData) => email(`[PennyVault alert] ${d.title}`, [d.summary, ...String(d.lines ?? '').split('\n')], d.link ? { label: 'Open the admin console', url: d.link } : undefined),
};

export type Template = keyof typeof templates;

export function render(template: Template, data: TemplateData): Rendered {
  return templates[template](data);
}

// ---------------------------------------------------------------- SMS (lib/sms.ts)

/**
 * Text messages to buyers, short enough for one or two SMS. Plain GSM characters only (a currency
 * sign like ₦ would make every part of the message shorter), so amounts use the currency code.
 */
const smsTexts: Partial<Record<Template, (d: TemplateData) => string>> = {
  customer_payment_reminder: (d) =>
    d.overdue === 'yes'
      ? `${d.store}: payment ${d.sequence}/${d.tenure} (${d.amount}) for ${d.item} is unpaid. Pay here: ${d.link}`
      : `${d.store}: payment ${d.sequence}/${d.tenure} (${d.amount}) for ${d.item} is due ${d.when}. ${d.card ? 'We will charge your card.' : `Pay here: ${d.link}`}`,
  customer_payment_overdue: (d) => `${d.store}: ${d.amount} for ${d.item} is ${d.days} overdue. Please pay now: ${d.link}`,
  customer_charge_failed: (d) => `${d.store}: your card payment of ${d.amount} for ${d.item} didn't go through. ${d.retry ? `We'll retry on ${d.retry}, or pay now: ` : 'Pay now: '}${d.link}`,
};

const SMS_SIGNS: [RegExp, string][] = [
  [/₦/g, 'NGN '],
  [/GH₵/g, 'GHS '],
  [/KSh /g, 'KES '],
  [/€/g, 'EUR '],
  [/[‘’]/g, "'"],
  [/[“”]/g, '"'],
  [/[–—]/g, '-'],
];

/** The SMS text for a template, or null if this message is email-only. */
export function renderSms(template: Template, data: TemplateData): string | null {
  const make = smsTexts[template];
  if (!make) return null;
  return SMS_SIGNS.reduce((s, [re, to]) => s.replace(re, to), make(data)).replace(/\s+/g, ' ').trim();
}

export const hasSms = (template: Template): boolean => template in smsTexts;
```
