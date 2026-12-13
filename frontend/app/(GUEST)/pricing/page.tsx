import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Pricing",
};

export default function PricingPage() {
  return (
    <>
      {/* page hero */}
      <section className="pv-page-hero pv-page-hero-compact">
        <div className="container">
          <div className="row justify-content-center text-center">
            <div className="col-lg-8">
              <div className="subtitle wow fadeInUp">Pricing</div>
              <h1 className="wow fadeInUp" data-wow-delay=".2s">Pay for the products <span className="id-color">you use</span></h1>
              <p className="lead mx-auto wow fadeInUp" data-wow-delay=".4s">One PennyVault account, priced product by product. No setup fee, and sandbox testing is always free.</p>
            </div>
          </div>
        </div>
      </section>

      {/* plans */}
      <section className="pt-0">
        <div className="container">
          <div className="row g-4">
            {/* installments */}
            <div className="col-lg-4">
              <div className="pvh-plan pvh-plan-featured wow fadeInUp">
                <div className="pvh-product-head">
                  <span className="pvh-product-icon"><i className="fa-regular fa-calendar-check"></i></span>
                  <span className="pvh-badge live">Live</span>
                </div>
                <div className="pvh-eyebrow">PennyVault</div>
                <h3>Installments</h3>
                <div className="pv-price">% <small>per successful payment</small></div>
                {/* TODO: confirm the success fee rate before launch */}
                <p className="pvh-plan-note">Rate to be confirmed at launch. No monthly fee.</p>
                <ul className="pv-checks">
                  <li><i className="fa-regular fa-check"></i>3 to 6-month payment plans</li>
                  <li><i className="fa-regular fa-check"></i>Paystack split payments to your bank</li>
                  <li><i className="fa-regular fa-check"></i>Passwordless customer checkout</li>
                  <li><i className="fa-regular fa-check"></i>Payment reminders</li>
                  <li><i className="fa-regular fa-check"></i>Free sandbox testing</li>
                </ul>
                <Link className="btn-main fx-slide w-100 mt-auto" href="/onboarding?product=installments"><span>Start Free Trial</span></Link>
              </div>
            </div>

            {/* affiliates */}
            <div className="col-lg-4">
              <div className="pvh-plan wow fadeInUp" data-wow-delay=".15s">
                <div className="pvh-product-head">
                  <span className="pvh-product-icon"><i className="fa-regular fa-user-group"></i></span>
                  <span className="pvh-badge live">Live</span>
                </div>
                <div className="pvh-eyebrow">PennyVault</div>
                <h3>Affiliates</h3>
                {/* TODO: set Affiliates pricing (per-sale % or monthly fee) */}
                <div className="pv-price pvh-price-tbc">Free <small>in sandbox</small></div>
                <p className="pvh-plan-note">Live rate confirmed with you before you take real sales.</p>
                <ul className="pv-checks">
                  <li><i className="fa-regular fa-check"></i>Branded affiliate sign-up page</li>
                  <li><i className="fa-regular fa-check"></i>Click and sale tracking</li>
                  <li><i className="fa-regular fa-check"></i>Affiliate portal</li>
                  <li><i className="fa-regular fa-check"></i>Bulk commission payouts</li>
                  <li><i className="fa-regular fa-check"></i>Free sandbox testing</li>
                </ul>
                <Link className="btn-main btn-outline fx-slide w-100 mt-auto" href="/onboarding?product=affiliates"><span>Start Free Trial</span></Link>
              </div>
            </div>

            {/* harjota */}
            <div className="col-lg-4">
              <div className="pvh-plan wow fadeInUp" data-wow-delay=".3s">
                <div className="pvh-product-head">
                  <span className="pvh-product-icon"><i className="fa-regular fa-chart-line"></i></span>
                  <span className="pvh-badge live">Live</span>
                </div>
                <div className="pvh-eyebrow">PennyVault</div>
                <h3>Harjota</h3>
                {/* TODO: set Harjota pricing (likely a monthly fee per business) */}
                <div className="pv-price pvh-price-tbc">Free <small>in sandbox</small></div>
                <p className="pvh-plan-note">Live rate confirmed with you before you take real sales.</p>
                <ul className="pv-checks">
                  <li><i className="fa-regular fa-check"></i>Every sales outlet in one place</li>
                  <li><i className="fa-regular fa-check"></i>Weekly profit and loss report</li>
                  <li><i className="fa-regular fa-check"></i>Outlet comparison and alerts</li>
                  <li><i className="fa-regular fa-check"></i>Export for your accountant</li>
                  <li><i className="fa-regular fa-check"></i>Installments and Affiliates data included</li>
                </ul>
                <Link className="btn-main btn-outline fx-slide w-100 mt-auto" href="/onboarding?product=harjota"><span>Start Free Trial</span></Link>
              </div>
            </div>
          </div>

          <div className="pvh-included wow fadeInUp">
            <b>Every product includes</b>
            <span><i className="fa-regular fa-id-card"></i>One account and team</span>
            <span><i className="fa-regular fa-code"></i>One script tag</span>
            <span><i className="fa-regular fa-flask"></i>Free sandbox</span>
            <span><i className="fa-regular fa-building-columns"></i>Paystack settlement</span>
          </div>
        </div>
      </section>

      {/* how installment fees work */}
      <section className="bg-light">
        <div className="container">
          <div className="row g-5 align-items-center">
            <div className="col-lg-6">
              <div className="subtitle wow fadeInUp">Installments</div>
              <h2 className="wow fadeInUp" data-wow-delay=".2s">How fees work</h2>
              <p className="wow fadeInUp" data-wow-delay=".3s">Fees are taken automatically through the Paystack split when each payment comes in. There are no invoices to pay.</p>
            </div>
            <div className="col-lg-6">
              <ul className="pv-checks mb-0">
                <li><i className="fa-regular fa-check"></i>You pay nothing until a customer pays you</li>
                <li><i className="fa-regular fa-check"></i>Your share settles to your bank via your Paystack subaccount</li>
                <li><i className="fa-regular fa-check"></i>No setup fee and no monthly fee</li>
                <li><i className="fa-regular fa-check"></i>Sandbox transactions are always free</li>
              </ul>
            </div>
          </div>
        </div>
      </section>

      {/* questions */}
      <section>
        <div className="container">
          <div className="row g-5">
            <div className="col-lg-4">
              <div className="subtitle wow fadeInUp">Questions</div>
              <h2 className="wow fadeInUp" data-wow-delay=".2s">Pricing questions</h2>
              <p>Something else? Email <a className="id-color" href="mailto:hello@pennyvault.com">hello@pennyvault.com</a>.</p>
            </div>
            <div className="col-lg-8">
              <div className="pvh-faq">
                <details open>
                  <summary>Can I use just one product?</summary>
                  <p>Yes. Pick the products you need when you sign up and turn others on later from your dashboard. You only pay for the ones you use.</p>
                </details>
                <details>
                  <summary>What does it cost to try?</summary>
                  <p>Nothing. Sandbox testing is free for all three products. We confirm your live rate before you take real sales, and you choose whether to continue.</p>
                </details>
                <details>
                  <summary>Do I need a separate account for each product?</summary>
                  <p>No. One business profile, one login and one team cover all three products.</p>
                </details>
                <details>
                  <summary>Who processes the payments?</summary>
                  <p>All payments go through Paystack and settle straight to your own bank account. PennyVault never holds your money.</p>
                </details>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* CTA (template parallax band) */}
      <section className="section-dark text-light relative overflow-hidden jarallax">
        <img src="/images/gallery/l7.webp" className="jarallax-img" alt="" />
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
