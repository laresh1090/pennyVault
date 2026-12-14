// Every email PennyVault sends. Values are always HTML-escaped. Missing optional lines
// (undefined) are left out. Automatic reminders and failed-payment emails come with collections (M7).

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
      undefined,
      BUYER_FOOTER,
    ),

  customer_payment_receipt: (d: TemplateData) =>
    email(
      `Receipt: ${d.amount} paid to ${d.store}`,
      [
        `Hi ${d.name},`,
        `We received your payment of ${d.amount} for ${d.item} (payment ${d.sequence} of ${d.tenure}).`,
        `Paid on ${d.date}${d.card ? ` with your ${d.card}` : ''}. Reference: ${d.reference}.`,
        d.last === 'yes' ? 'That was your last payment. Thank you!' : `Left to pay: ${d.remaining}. Next payment: ${d.next}.`,
      ],
      undefined,
      BUYER_FOOTER,
    ),

  // Sent when the store presses "Send reminder" on a plan (automatic reminders come with M7).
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
      undefined,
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
};

export type Template = keyof typeof templates;

export function render(template: Template, data: TemplateData): Rendered {
  return templates[template](data);
}
