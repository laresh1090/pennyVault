import type { Metadata } from "next";
import Link from "next/link";
import CopyCode from "@/components/ui/copy-code";
import { widgetSnippet } from "@/lib/snippet";

export const metadata: Metadata = {
  title: "Docs",
  description: "PennyVault - zero-code installment payments infrastructure for high-ticket merchants.",
};

const SESSION_SAMPLE = `curl https://api.pennyvault.com/v1/sessions \\
  -H "Authorization: Bearer sk_test_..." \\
  -H "Content-Type: application/json" \\
  -d '{
    "item": { "name": "Toyota Corolla 2019", "priceKobo": "1250000000" },
    "merchantRef": "ORDER-1029",
    "returnUrl": "https://yourshop.com/orders/1029"
  }'

# → { "id": "cmx...", "checkoutUrl": "https://pay.pennyvault.com/checkout/cmx...", "plans": [...] }`;

const SESSION_BUTTON = `<!-- the button for that checkout, on your page -->
<div data-pennyvault data-session="cmx..."></div>

<!-- or from an app: open checkoutUrl in a browser or WebView,
     with "returnUrl": "myapp://pennyvault/done" -->`;

const PLANS_SAMPLE = `# find the plan for your order
curl "https://api.pennyvault.com/v1/plans?merchantRef=ORDER-1029" -H "Authorization: Bearer sk_test_..."

# read one plan, or mark the item handed over
curl https://api.pennyvault.com/v1/plans/<id> -H "Authorization: Bearer sk_test_..."
curl -X POST https://api.pennyvault.com/v1/plans/<id>/release -H "Authorization: Bearer sk_test_..."`;

const EVENT_SAMPLE = `POST /pennyvault/webhooks
X-PennyVault-Event: payment.succeeded
X-PennyVault-Event-Id: evt_3f9c0a...
X-PennyVault-Signature: t=1734250000,v1=5f2c...e9

{
  "id": "evt_3f9c0a...",
  "object": "event",
  "type": "payment.succeeded",
  "created": "2026-12-15T09:00:04.512Z",
  "mode": "test",
  "data": {
    "payment": { "reference": "pv_in_...", "kind": "INSTALLMENT", "status": "SUCCESS", "amountKobo": "4320000", "sequence": 2 },
    "plan": { "id": "cmx...", "status": "ACTIVE", "merchantRef": "ORDER-1029", "paidCount": 2, ... }
  }
}`;

const VERIFY_SAMPLE = `import crypto from "node:crypto";

// raw = the request body exactly as received (not re-encoded JSON)
function fromPennyVault(raw, header, secret) {
  const parts = Object.fromEntries(header.split(",").map((p) => p.trim().split("=")));
  const expected = crypto.createHmac("sha256", secret).update(\`\${parts.t}.\${raw}\`).digest("hex");
  const fresh = Math.abs(Date.now() / 1000 - Number(parts.t)) < 300; // 5 minutes
  return fresh && !!parts.v1 && parts.v1.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(parts.v1), Buffer.from(expected));
}`;

const CSV_SAMPLE = `date,outlet,amount,note
2026-11-04,Lekki showroom,450000,Sofa set
2026-11-04,Ikeja market stall,62000,Daily total
2026-11-05,Instagram,38500,Order via DM`;

export default function DocsPage() {
  return (
    <>
      {/* page hero */}
      <section className="pv-page-hero">
        <div className="container">
          <div className="row g-5 align-items-center">
            <div className="col-lg-6">
              <div className="subtitle wow fadeInUp">Docs</div>
              <h1 className="wow fadeInUp" data-wow-delay=".2s">One script tag for <span className="id-color">every product</span></h1>
              <p className="lead wow fadeInUp" data-wow-delay=".4s">Paste this once, just before the closing <code className="pv-inline">&lt;/body&gt;</code> tag on your website. Replace the <code className="pv-inline">data-key</code> value with your public key (<code className="pv-inline">pk_...</code>) shown at the end of onboarding or in Dashboard → Settings.</p>
            </div>
            <div className="col-lg-6">
              <CopyCode code={widgetSnippet()} wow />
            </div>
          </div>
        </div>
      </section>

      {/* product jump bar */}
      <div className="pvh-docnav">
        <div className="container">
          <a href="#install"><i className="fa-regular fa-code"></i>Install</a>
          <a href="#installments-docs"><i className="fa-regular fa-calendar-check"></i>Installments</a>
          <a href="#affiliates-docs"><i className="fa-regular fa-user-group"></i>Affiliates</a>
          <a href="#harjota-docs"><i className="fa-regular fa-chart-line"></i>Harjota</a>
        </div>
      </div>

      {/* platforms */}
      <section id="install">
        <div className="container">
          <div className="row mb-4">
            <div className="col-lg-7">
              <h2 className="wow fadeInUp">Where to paste it</h2>
              <p className="lead wow fadeInUp" data-wow-delay=".2s">Works on any website. Pick your platform.</p>
            </div>
          </div>
          <div className="row g-4">
            <div className="col-md-3 col-sm-6">
              <div className="pv-card h-100 wow fadeInUp">
                <i className="fs-40 id-color fa-brands fa-shopify mb-3 d-block"></i>
                <h4>Shopify</h4>
                Online Store → Themes → Edit code → open <code className="pv-inline">theme.liquid</code> and paste above <code className="pv-inline">&lt;/body&gt;</code>.
              </div>
            </div>
            <div className="col-md-3 col-sm-6">
              <div className="pv-card h-100 wow fadeInUp" data-wow-delay=".1s">
                <i className="fs-40 id-color fa-brands fa-wordpress mb-3 d-block"></i>
                <h4>WordPress</h4>
                Use a header/footer code plugin, or paste into your theme&apos;s <code className="pv-inline">footer.php</code>.
              </div>
            </div>
            <div className="col-md-3 col-sm-6">
              <div className="pv-card h-100 wow fadeInUp" data-wow-delay=".2s">
                <i className="fs-40 id-color fa-regular fa-w mb-3 d-block"></i>
                <h4>Wix</h4>
                Settings → Custom Code → Add Code, apply to all pages, placed at Body - end.
              </div>
            </div>
            <div className="col-md-3 col-sm-6">
              <div className="pv-card h-100 wow fadeInUp" data-wow-delay=".3s">
                <i className="fs-40 id-color fa-regular fa-code mb-3 d-block"></i>
                <h4>Custom Site</h4>
                Paste the tag into your main layout template so it loads on every product page.
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* installments */}
      <section id="installments-docs" className="bg-light">
        <div className="container">
          <div className="row mb-4">
            <div className="col-lg-8">
              <div className="pvh-doc-tag"><i className="fa-regular fa-calendar-check"></i> PennyVault Installments <span className="pvh-badge live">Live</span></div>
              <h2 className="wow fadeInUp">Test, connect and go live</h2>
            </div>
          </div>
          <div className="row g-5 align-items-center pv-feature">
            <div className="col-lg-6">
              <div className="pv-feature-panel wow fadeInUp">
                <img src="/images/background/8.webp" alt="Developer testing on a laptop" />
              </div>
            </div>
            <div className="col-lg-6">
              <div className="ps-lg-5">
                <h3>Test safely in sandbox mode</h3>
                <p>Every account starts in sandbox mode. Use the test area in your dashboard to click your own widget, choose a test plan and simulate payments with test cards. When everything works, switch the toggle to live and your script uses your live keys automatically.</p>
                <div className="d-flex flex-wrap gap-4"><Link className="pv-textlink" href="/dashboard">Open sandbox testing <i className="fa-regular fa-arrow-right"></i></Link><Link className="pv-textlink" href="/checkout">Preview the customer checkout <i className="fa-regular fa-arrow-right"></i></Link></div>
              </div>
            </div>
          </div>

          <div className="row g-5">
            <div className="col-lg-6">
              <div className="pv-card h-100">
                <h4>Webhook events</h4>
                <p>Add your endpoint in Dashboard → Settings → Webhooks and we&apos;ll send:</p>
                <ul className="pv-checks mb-0">
                  <li><i className="fa-regular fa-check"></i><span><code className="pv-inline">plan.created</code> - a customer paid the first installment and the plan started</span></li>
                  <li><i className="fa-regular fa-check"></i><span><code className="pv-inline">payment.succeeded</code> - any payment on a plan went through</span></li>
                  <li><i className="fa-regular fa-check"></i><span><code className="pv-inline">payment.failed</code> - an automatic monthly charge was declined</span></li>
                  <li><i className="fa-regular fa-check"></i><span><code className="pv-inline">plan.completed</code> - the last payment was made</span></li>
                  <li><i className="fa-regular fa-check"></i><span><code className="pv-inline">plan.paid_off</code> - the customer paid everything off early</span></li>
                  <li><i className="fa-regular fa-check"></i><span><code className="pv-inline">plan.defaulted</code> - payments stayed late past your grace days</span></li>
                  <li><i className="fa-regular fa-check"></i><span><code className="pv-inline">plan.cancelled</code> - you cancelled the plan</span></li>
                </ul>
              </div>
            </div>
            <div className="col-lg-6">
              <div className="pv-card h-100">
                <h4>Go-live checklist</h4>
                <ul className="pv-checks mb-0">
                  <li><i className="fa-regular fa-check"></i>Bank details added and Paystack subaccount created</li>
                  <li><i className="fa-regular fa-check"></i>Script tag installed on your website</li>
                  <li><i className="fa-regular fa-check"></i>Test plan completed in sandbox mode</li>
                  <li><i className="fa-regular fa-check"></i>Webhook endpoint added (optional)</li>
                  <li><i className="fa-regular fa-check"></i>Toggle switched to live mode</li>
                </ul>
              </div>
            </div>
          </div>

          <div className="row g-5 mt-1" id="server-api">
            <div className="col-lg-5">
              <h3>Server API: prices your server decides</h3>
              <p>For the strongest price protection, or for prices that only your system knows (cars, custom orders), create the checkout from your server with your <b>secret key</b>. The buyer can&apos;t change the price, because it never comes from the page.</p>
              <ul className="pv-checks">
                <li><i className="fa-regular fa-check"></i><span><code className="pv-inline">POST /v1/sessions</code> - a checkout for a catalog item (<code className="pv-inline">product</code>) or any item and price (<code className="pv-inline">item</code>). It lasts 60 minutes by default (<code className="pv-inline">expiresInMinutes</code>, up to a day)</span></li>
                <li><i className="fa-regular fa-check"></i><span><code className="pv-inline">GET /v1/sessions/:id</code> - its status, and the plan once paid</span></li>
                <li><i className="fa-regular fa-check"></i><span><code className="pv-inline">GET /v1/plans?merchantRef=</code> and <code className="pv-inline">GET /v1/plans/:id</code> - find and read plans</span></li>
                <li><i className="fa-regular fa-check"></i><span><code className="pv-inline">POST /v1/plans/:id/release</code> - you handed the item over</span></li>
              </ul>
              <p className="mb-0">Money is always in kobo, as a string. Your secret key sets the mode: <code className="pv-inline">sk_test_</code> for sandbox, <code className="pv-inline">sk_live_</code> for real payments. Never put it in a web page or an app.</p>
            </div>
            <div className="col-lg-7">
              <CopyCode code={SESSION_SAMPLE} />
              <div className="mt-3"><CopyCode code={SESSION_BUTTON} /></div>
              <div className="mt-3"><CopyCode code={PLANS_SAMPLE} /></div>
            </div>
          </div>

          <div className="row g-5 mt-1" id="webhooks">
            <div className="col-lg-5">
              <h3>Webhooks: signed, retried, in order of what happened</h3>
              <p>Each event is a JSON POST to your endpoint. Answer with any 2xx status within 10 seconds, then do the slow work. If your server is down we try again after 1 minute, 5 minutes, 30 minutes, 2 hours, 6 hours and 24 hours.</p>
              <ul className="pv-checks mb-0">
                <li><i className="fa-regular fa-check"></i><span><b>Check the signature</b> with your endpoint&apos;s signing secret (Settings → Webhooks). <code className="pv-inline">v1</code> is an HMAC-SHA256 of <code className="pv-inline">&lt;t&gt;.&lt;body&gt;</code>.</span></li>
                <li><i className="fa-regular fa-check"></i><span><b>Refuse old events</b>: <code className="pv-inline">t</code> more than 5 minutes ago.</span></li>
                <li><i className="fa-regular fa-check"></i><span><b>Skip repeats</b>: an event keeps its <code className="pv-inline">id</code> on every retry.</span></li>
                <li><i className="fa-regular fa-check"></i><span>The <code className="pv-inline">plan</code> in every event is the same object <code className="pv-inline">GET /v1/plans/:id</code> returns.</span></li>
              </ul>
            </div>
            <div className="col-lg-7">
              <CopyCode code={EVENT_SAMPLE} />
              <div className="mt-3"><CopyCode code={VERIFY_SAMPLE} /></div>
            </div>
          </div>
        </div>
      </section>

      {/* affiliates */}
      <section id="affiliates-docs">
        <div className="container">
          <div className="row mb-4">
            <div className="col-lg-8">
              <div className="pvh-doc-tag"><i className="fa-regular fa-user-group"></i> PennyVault Affiliates <span className="pvh-badge live">Live</span></div>
              <h2 className="wow fadeInUp">Track referrals with the same script</h2>
              <p className="lead">Affiliates runs on the same script as Installments. Set up your program during onboarding or from the dashboard.</p>
            </div>
          </div>
          <div className="row g-4">
            <div className="col-lg-4">
              <div className="pv-card h-100">
                <h4>1. Turn it on</h4>
                <p className="mb-0">Switch on Affiliates in your dashboard and set your commission rule. No new code: the script tag you already installed starts tracking referrals.</p>
              </div>
            </div>
            <div className="col-lg-4">
              <div className="pv-card h-100">
                <h4>2. Share links</h4>
                <p className="mb-2">Each approved affiliate gets a link with their code, for example:</p>
                <code className="pv-inline">yourshop.com/?ref=tunde</code>
                <p className="mt-2 mb-0">The script remembers the code on the visitor&apos;s device, so a purchase days later is still credited.</p>
              </div>
            </div>
            <div className="col-lg-4">
              <div className="pv-card h-100">
                <h4>3. Sales are credited</h4>
                <p className="mb-0">Payments made through PennyVault are matched to the affiliate automatically. For sales taken elsewhere, record them in the dashboard or send them through the API.</p>
              </div>
            </div>
          </div>
          <div className="row g-4 mt-1">
            <div className="col-lg-6">
              <div className="pv-card h-100">
                <h4>Planned webhook events</h4>
                <ul className="pv-checks mb-0">
                  <li><i className="fa-regular fa-check"></i><span><code className="pv-inline">affiliate.joined</code> - someone applied to your program</span></li>
                  <li><i className="fa-regular fa-check"></i><span><code className="pv-inline">referral.converted</code> - a referred visitor made a purchase</span></li>
                  <li><i className="fa-regular fa-check"></i><span><code className="pv-inline">commission.paid</code> - an affiliate was paid</span></li>
                </ul>
                {/* TODO: confirm event names with the backend before launch */}
              </div>
            </div>
            <div className="col-lg-6">
              <div className="pv-card h-100">
                <h4>Before you invite affiliates</h4>
                <ul className="pv-checks mb-0">
                  <li><i className="fa-regular fa-check"></i>Script tag installed on every page people land on</li>
                  <li><i className="fa-regular fa-check"></i>Commission rule and payout schedule set</li>
                  <li><i className="fa-regular fa-check"></i>Test referral completed in sandbox mode</li>
                  <li><i className="fa-regular fa-check"></i>Sign-up page shared with your first affiliates</li>
                </ul>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* harjota */}
      <section id="harjota-docs" className="bg-light">
        <div className="container">
          <div className="row mb-4">
            <div className="col-lg-8">
              <div className="pvh-doc-tag"><i className="fa-regular fa-chart-line"></i> PennyVault Harjota <span className="pvh-badge live">Live</span></div>
              <h2 className="wow fadeInUp">Bring your sales outlets in</h2>
              <p className="lead">Harjota doesn&apos;t need the script tag. You add your outlets during onboarding or from the dashboard.</p>
            </div>
          </div>
          <div className="row g-4">
            <div className="col-lg-4">
              <div className="pv-card h-100">
                <i className="fs-40 id-color fa-regular fa-plug mb-3 d-block"></i>
                <h4>Connected automatically</h4>
                <p className="mb-0">PennyVault Installments and Affiliates appear as outlets on their own. Connect your Paystack account to bring in your other online sales.</p>
              </div>
            </div>
            <div className="col-lg-4">
              <div className="pv-card h-100">
                <i className="fs-40 id-color fa-regular fa-file-csv mb-3 d-block"></i>
                <h4>Spreadsheet import</h4>
                <p className="mb-0">Upload a POS export or spreadsheet. We match the columns for you and remember them for next time.</p>
              </div>
            </div>
            <div className="col-lg-4">
              <div className="pv-card h-100">
                <i className="fs-40 id-color fa-regular fa-pen-to-square mb-3 d-block"></i>
                <h4>Quick daily entry</h4>
                <p className="mb-0">For cash, WhatsApp or market sales, enter the day&apos;s total per outlet in a few seconds from your phone.</p>
              </div>
            </div>
          </div>
          <div className="row g-5 align-items-center mt-1">
            <div className="col-lg-5">
              <h3>Spreadsheet format</h3>
              <p>Any layout works, but these columns import without any matching. One row per sale or per day.</p>
            </div>
            <div className="col-lg-7">
              <CopyCode code={CSV_SAMPLE} />
            </div>
          </div>
        </div>
      </section>

      {/* CTA (template parallax band) */}
      <section className="section-dark text-light relative overflow-hidden jarallax">
        <img src="/images/gallery/l8.webp" className="jarallax-img" alt="" />
        <div className="sw-overlay op-7"></div>
        <div className="container relative z-2">
          <div className="row justify-content-center text-center">
            <div className="col-lg-7">
              <h2 className="wow fadeInUp">Start with one product. Add the rest when you&apos;re ready.</h2>
              <p className="wow fadeInUp" data-wow-delay=".2s">Create your account, test everything in sandbox mode, then go live.</p>
              <div className="d-flex flex-wrap gap-3 justify-content-center mt-4 wow fadeInUp" data-wow-delay=".4s">
                <Link className="btn-main fx-slide" href="/onboarding"><span>Start Free Trial</span></Link>
                <Link className="btn-main btn-line fx-slide" href="/#products"><span>See All Products</span></Link>
              </div>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
