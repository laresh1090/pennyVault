import type { Metadata } from "next";
import Link from "next/link";
import CopyCode from "@/components/ui/copy-code";
import InstallmentCalculator from "@/components/products/installment-calculator";
import { widgetSnippet } from "@/lib/snippet";

export const metadata: Metadata = {
  title: { absolute: "PennyVault Installments - Installment Payments for High-Ticket Merchants" },
  description: "PennyVault - zero-code installment payments infrastructure for high-ticket merchants.",
};

export default function InstallmentsPage() {
  return (
    <>
      {/* hero */}
      <section id="section-hero" className="pv-hero">
        <div className="container">
          <div className="row g-5 align-items-start">

            <div className="col-lg-6 pv-hero-text">
              <div className="subtitle wow fadeInUp">Installments for high-ticket merchants</div>
              <h1 className="wow fadeInUp" data-wow-delay=".2s">Turn window shoppers into <span className="id-color">buyers</span></h1>
              <p className="lead wow fadeInUp" data-wow-delay=".4s">Let customers pay for cars, property and furniture over 3 to 6 months. Paste one script tag on your website and every payment settles to your bank through Paystack.</p>
              <div className="d-flex flex-wrap align-items-center gap-4 mt-4 wow fadeInUp" data-wow-delay=".6s">
                <Link className="btn-main fx-slide" href="/onboarding?product=installments"><span>Start Free Trial</span></Link>
                <Link className="pv-textlink" href="/docs">or View Documentation <i className="fa-regular fa-arrow-right"></i></Link>
              </div>
              <ul className="pv-points wow fadeInUp" data-wow-delay=".8s">
                <li><i className="fa-regular fa-check id-color"></i>No code</li>
                <li><i className="fa-regular fa-check id-color"></i>Paystack split payments</li>
                <li><i className="fa-regular fa-check id-color"></i>Free sandbox testing</li>
              </ul>
            </div>

            <div className="col-lg-6">
              <div className="pv-hero-visual">
                <img src="/images/misc/p1.webp" className="pv-hero-img wow fadeIn" alt="Couple happy with their new purchase" />

                {/* floating "payment received" chip (illustrative) */}
                <div className="pv-float pv-float-chip">
                  <div className="pv-chip-card wow fadeInUp" data-wow-delay=".8s">
                    <span className="pv-chip-icon"><i className="fa-regular fa-check"></i></span>
                    <div><b>Payment received</b><span>Settled via Paystack</span></div>
                  </div>
                </div>

                {/* calculator card (outer div floats, inner div animates in) */}
                <div className="pv-float pv-float-calc">
                  <InstallmentCalculator initialPrice="1,000,000" />
                </div>
              </div>
            </div>

          </div>
        </div>
      </section>

      {/* features (installments only) */}
      <section id="features">
        <div className="container">
          <div className="row mb-5">
            <div className="col-lg-7">
              <h2 className="wow fadeInUp">Simple, flexible installments</h2>
              <p className="lead wow fadeInUp" data-wow-delay=".2s">High-ticket items are hard to sell in one payment. Getting paid over time shouldn&apos;t be.</p>
            </div>
          </div>

          {/* row 1 */}
          <div className="row g-5 align-items-center pv-feature">
            <div className="col-lg-6">
              <div className="pv-feature-panel wow fadeInUp">
                <img src="/images/misc/s1.webp" alt="Customer's newly furnished living room" />
              </div>
            </div>
            <div className="col-lg-6">
              <div className="ps-lg-5">
                <h3>Let customers pay over 3 to 6 months</h3>
                <p>Your customer chooses a payment plan right on your product page. They pay the first installment today and the rest is collected automatically each month.</p>
                <ul className="pv-checks">
                  <li><i className="fa-regular fa-check"></i>3, 4, 5 or 6-month plans</li>
                  <li><i className="fa-regular fa-check"></i>Automatic monthly collection</li>
                  <li><i className="fa-regular fa-check"></i>Payment reminders by email</li>
                </ul>
              </div>
            </div>
          </div>

          {/* row 2 */}
          <div className="row g-5 align-items-center pv-feature">
            <div className="col-lg-6 order-lg-2">
              <div className="pv-feature-panel wow fadeInUp">
                <img src="/images/background/8.webp" alt="Customer checking out on a laptop" />
              </div>
            </div>
            <div className="col-lg-6 order-lg-1">
              <div className="pe-lg-5">
                <h3>Passwordless checkout your customers will finish</h3>
                <p>No account to create and no password to remember. Customers confirm with a one-time code and pay securely through Paystack.</p>
                <ul className="pv-checks">
                  <li><i className="fa-regular fa-check"></i>One-time code verification</li>
                  <li><i className="fa-regular fa-check"></i>Card payments secured by Paystack</li>
                  <li><i className="fa-regular fa-check"></i>Works on mobile and desktop</li>
                </ul>
              </div>
            </div>
          </div>

          {/* row 3 */}
          <div className="row g-5 align-items-center pv-feature">
            <div className="col-lg-6">
              <div className="pv-feature-panel wow fadeInUp">
                <img src="/images/background/5.webp" alt="Business team celebrating" />
              </div>
            </div>
            <div className="col-lg-6">
              <div className="ps-lg-5">
                <h3>Get paid on every installment</h3>
                <p>Each payment is split through Paystack and settled straight into your own subaccount. Track every plan, milestone and due date from your dashboard.</p>
                <ul className="pv-checks">
                  <li><i className="fa-regular fa-check"></i>Paystack split payments to your bank</li>
                  <li><i className="fa-regular fa-check"></i>Every buyer plan in one dashboard</li>
                  <li><i className="fa-regular fa-check"></i>Sandbox mode to test before going live</li>
                </ul>
                <Link className="pv-textlink" href="/docs">See how settlement works <i className="fa-regular fa-arrow-right"></i></Link>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* how it works */}
      <section id="how-it-works" className="bg-light">
        <div className="container">
          <div className="row g-4 justify-content-center">
            <div className="col-lg-6 text-center">
              <div className="subtitle wow fadeInUp">How It Works</div>
              <h2 className="wow fadeInUp" data-wow-delay=".2s">Live in under 3 minutes</h2>
            </div>
          </div>
          <div className="row g-4">
            <div className="col-lg-3 col-sm-6">
              <div className="wow fadeInUp">
                <h3 className="fs-48 id-color mb-2">01</h3>
                <h4>Create your profile</h4>
                <p>Business name, industry, country and currency.</p>
              </div>
            </div>
            <div className="col-lg-3 col-sm-6">
              <div className="wow fadeInUp" data-wow-delay=".2s">
                <h3 className="fs-48 id-color mb-2">02</h3>
                <h4>Add your bank</h4>
                <p>We set up your Paystack subaccount for payouts.</p>
              </div>
            </div>
            <div className="col-lg-3 col-sm-6">
              <div className="wow fadeInUp" data-wow-delay=".4s">
                <h3 className="fs-48 id-color mb-2">03</h3>
                <h4>Paste the script</h4>
                <p>One line on Shopify, WordPress, Wix or any site.</p>
              </div>
            </div>
            <div className="col-lg-3 col-sm-6">
              <div className="wow fadeInUp" data-wow-delay=".6s">
                <h3 className="fs-48 id-color mb-2">04</h3>
                <h4>Test, then go live</h4>
                <p>Try it in sandbox mode, then switch to live.</p>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* who it's for (template room-card style) */}
      <section>
        <div className="container">
          <div className="row g-4 justify-content-center">
            <div className="col-lg-6 text-center">
              <div className="subtitle wow fadeInUp">Who It&apos;s For</div>
              <h2 className="wow fadeInUp" data-wow-delay=".2s">Built for businesses that sell big-ticket items</h2>
            </div>
          </div>

          <div className="row g-4">
            {/* TODO: replace with a car showroom photo, e.g. images/industries/cars.jpg */}
            <div className="col-lg-3 col-sm-6">
              <div className="pv-industry pv-industry-placeholder rounded-1 overflow-hidden relative text-light wow fadeInUp">
                <i className="fa-regular fa-car"></i>
                <div className="pv-industry-text">
                  <h4 className="mb-1">Car Dealers</h4>
                  <p className="mb-0">Let buyers drive away on a payment plan.</p>
                </div>
              </div>
            </div>
            <div className="col-lg-3 col-sm-6">
              <div className="pv-industry hover rounded-1 overflow-hidden relative text-light wow fadeInUp" data-wow-delay=".1s">
                <img src="/images/gallery/l6.webp" className="hover-scale-1-1" alt="Modern house" />
                <div className="gradient-edge-bottom abs w-100 h-60 bottom-0"></div>
                <div className="pv-industry-text">
                  <h4 className="mb-1">Real Estate</h4>
                  <p className="mb-0">Collect property payments on a schedule.</p>
                </div>
              </div>
            </div>
            <div className="col-lg-3 col-sm-6">
              <div className="pv-industry hover rounded-1 overflow-hidden relative text-light wow fadeInUp" data-wow-delay=".2s">
                <img src="/images/misc/s1.webp" className="hover-scale-1-1" alt="Furnished living room" />
                <div className="gradient-edge-bottom abs w-100 h-60 bottom-0"></div>
                <div className="pv-industry-text">
                  <h4 className="mb-1">Furniture</h4>
                  <p className="mb-0">Make premium pieces affordable.</p>
                </div>
              </div>
            </div>
            <div className="col-lg-3 col-sm-6">
              <div className="pv-industry hover rounded-1 overflow-hidden relative text-light wow fadeInUp" data-wow-delay=".3s">
                <img src="/images/facilities-nearby/4.webp" className="hover-scale-1-1" alt="Shopper with bags" />
                <div className="gradient-edge-bottom abs w-100 h-60 bottom-0"></div>
                <div className="pv-industry-text">
                  <h4 className="mb-1">Retail</h4>
                  <p className="mb-0">Add installments to gadgets and appliances.</p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* integration */}
      <section className="bg-light">
        <div className="container">
          <div className="row g-5 align-items-center justify-content-between">
            <div className="col-lg-5">
              <div className="subtitle wow fadeInUp">Integration</div>
              <h2 className="wow fadeInUp" data-wow-delay=".2s">One line of code on any website</h2>
              <p>Paste the universal script tag once and the installment option appears on your product pages. Works on Shopify, WordPress, Wix or a custom site.</p>
              <Link className="btn-main btn-outline fx-slide" href="/docs"><span>Read the Docs</span></Link>
            </div>
            <div className="col-lg-6">
              <CopyCode code={widgetSnippet()} />
            </div>
          </div>
        </div>
      </section>

      {/* CTA (template parallax band) */}
      <section className="section-dark text-light relative overflow-hidden jarallax">
        <img src="/images/background/2.webp" className="jarallax-img" alt="" />
        <div className="sw-overlay op-7"></div>
        <div className="container relative z-2">
          <div className="row justify-content-center text-center">
            <div className="col-lg-7">
              <h2 className="wow fadeInUp">Start offering installments in just 3 minutes</h2>
              <p className="wow fadeInUp" data-wow-delay=".2s">Create your account, test everything in sandbox mode, then go live.</p>
              <div className="d-flex flex-wrap gap-3 justify-content-center mt-4 wow fadeInUp" data-wow-delay=".4s">
                <Link className="btn-main fx-slide" href="/onboarding?product=installments"><span>Start Free Trial</span></Link>
                <Link className="btn-main btn-line fx-slide" href="/pricing"><span>See Pricing</span></Link>
              </div>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
