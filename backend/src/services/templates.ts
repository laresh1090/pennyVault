// Merchant-account emails. Customer templates (OTP, receipts, reminders...) are added
// with checkout and collections.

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
};

export type Template = keyof typeof templates;

export function render(template: Template, data: TemplateData): Rendered {
  return templates[template](data);
}
