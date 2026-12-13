import type { Metadata } from "next";
import Link from "next/link";
import CopyCode from "@/components/ui/copy-code";
import { widgetSnippet } from "@/lib/snippet";

export const metadata: Metadata = {
  title: { absolute: "PennyVault Affiliates - No-Code Affiliate Program for Your Business" },
  description: "PennyVault Affiliates - sign up, track and pay affiliates from one no-code widget.",
};

export default function AffiliatesPage() {
  return (
    <>
      {/* hero */}
      <section id="section-hero" className="pv-hero pvh-hero">
        <div className="container">
          <div className="row g-5 align-items-start">
            <div className="col-lg-6 pv-hero-text">
              <div className="subtitle wow fadeInUp">PennyVault Affiliates</div>
              <h1 className="wow fadeInUp" data-wow-delay=".2s">
                Let other people <span className="id-color">sell for you</span>
              </h1>
              <p className="lead wow fadeInUp" data-wow-delay=".4s">
                Run your own affiliate program without writing code. Sign up affiliates, give them tracked links, see every sale they bring
                in and pay their commission through Paystack.
              </p>
              <div className="d-flex flex-wrap align-items-center gap-4 mt-4 wow fadeInUp" data-wow-delay=".6s">
                <Link className="btn-main fx-slide" href="/onboarding?product=affiliates">
                  <span>Start Free Trial</span>
                </Link>
                <a className="pv-textlink" href="#how-it-works">
                  See how it works <i className="fa-regular fa-arrow-right"></i>
                </a>
              </div>
              <ul className="pv-points wow fadeInUp" data-wow-delay=".8s">
                <li>
                  <i className="fa-regular fa-check id-color"></i>No code
                </li>
                <li>
                  <i className="fa-regular fa-check id-color"></i>Pay only on real sales
                </li>
                <li>
                  <i className="fa-regular fa-check id-color"></i>Paystack payouts
                </li>
              </ul>
            </div>

            {/* hero visual: affiliate checking earnings (illustrative figures) */}
            <div className="col-lg-6">
              <div className="pvh-visual">
                <img
                  src="/images/pv/hero-restaurant.webp"
                  className="pvh-hero-img pvh-img-affiliate wow fadeIn"
                  alt="Affiliate checking his earnings on his phone"
                />

                <div className="pv-float pvh-float-a">
                  <div className="pv-chip-card wow fadeInUp" data-wow-delay=".5s">
                    <span className="pv-chip-icon">
                      <i className="fa-regular fa-naira-sign"></i>
                    </span>
                    <div>
                      <b>Commission earned &middot; ₦18,500</b>
                      <span>Sale from your Instagram link</span>
                    </div>
                  </div>
                </div>

                <div className="pv-float pvh-float-b">
                  <div className="pv-chip-card wow fadeInUp" data-wow-delay=".8s">
                    <span className="pv-chip-icon pvh-icon-amber">
                      <i className="fa-regular fa-arrow-pointer"></i>
                    </span>
                    <div>
                      <b>126 clicks today</b>
                      <span>pennyvault.link/kemi?ref=tunde</span>
                    </div>
                  </div>
                </div>

                <div className="pv-float pvh-float-c">
                  <div className="pvh-mini wow fadeInUp" data-wow-delay="1.1s">
                    <div className="pvh-mini-head">
                      <span className="pvh-mini-icon">
                        <i className="fa-regular fa-wallet"></i>
                      </span>
                      <span>Your earnings</span>
                    </div>
                    <div className="pv-calc-small">This month</div>
                    <div className="pvh-mini-big">₦259,000</div>
                    <div className="pvh-mini-note">
                      <i className="fa-regular fa-circle-check"></i> Next payout Friday
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* features */}
      <section id="features">
        <div className="container">
          <div className="row mb-5">
            <div className="col-lg-7">
              <h2 className="wow fadeInUp">A sales team you only pay when they deliver</h2>
              <p className="lead wow fadeInUp" data-wow-delay=".2s">
                Customers, creators, agents and resellers already talk about your business. Give them a reason to send buyers your way.
              </p>
            </div>
          </div>

          {/* row 1: sign-up page */}
          <div className="row g-5 align-items-center pv-feature">
            <div className="col-lg-6">
              <div className="pv-feature-panel wow fadeInUp">
                <div className="pvh-mock pvh-join">
                  <div className="pvh-join-brand">
                    <span>KF</span>
                    <div>
                      <b>Kemi Furniture</b>
                      <small>Affiliate program</small>
                    </div>
                  </div>
                  <h4>Earn 5% on every sale you refer</h4>
                  <div className="pvh-field">
                    <label>Full name</label>
                    <div>Tunde Adeyemi</div>
                  </div>
                  <div className="pvh-field">
                    <label>Where will you share your link?</label>
                    <div>Instagram, WhatsApp status</div>
                  </div>
                  <div className="pvh-field">
                    <label>Bank for payouts</label>
                    <div>GTBank &middot; 0123••••89</div>
                  </div>
                  <div className="pvh-join-btn">Apply to join</div>
                </div>
              </div>
            </div>
            <div className="col-lg-6">
              <div className="ps-lg-5">
                <h3>Your own affiliate sign-up page</h3>
                <p>
                  Get a sign-up page with your name and colours on it. Share the link and people apply to promote your business. You decide
                  who gets in.
                </p>
                <ul className="pv-checks">
                  <li>
                    <i className="fa-regular fa-check"></i>Approve applicants or let everyone in
                  </li>
                  <li>
                    <i className="fa-regular fa-check"></i>Collect bank details for payouts up front
                  </li>
                  <li>
                    <i className="fa-regular fa-check"></i>Invite your best customers directly
                  </li>
                </ul>
              </div>
            </div>
          </div>

          {/* row 2: tracking */}
          <div className="row g-5 align-items-center pv-feature">
            <div className="col-lg-6 order-lg-2">
              <div className="pv-feature-panel pvh-panel-dark wow fadeInUp">
                <div className="pvh-mock pvh-dark-ui">
                  <div className="pvh-mock-head">
                    <b>Top affiliates</b>
                    <span className="pv-tag green">This month</span>
                  </div>
                  <div className="pv-table-wrap">
                    <table className="pv-table pvh-table">
                      <thead>
                        <tr>
                          <th>Affiliate</th>
                          <th>Clicks</th>
                          <th>Sales</th>
                          <th>Revenue</th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr>
                          <td>
                            <span className="pvh-avatar">TA</span>Tunde A.
                          </td>
                          <td>1,940</td>
                          <td>14</td>
                          <td>₦5,180,000</td>
                        </tr>
                        <tr>
                          <td>
                            <span className="pvh-avatar">AO</span>Amaka O.
                          </td>
                          <td>1,212</td>
                          <td>9</td>
                          <td>₦3,330,000</td>
                        </tr>
                        <tr>
                          <td>
                            <span className="pvh-avatar">KM</span>Kofi M.
                          </td>
                          <td>988</td>
                          <td>6</td>
                          <td>₦2,220,000</td>
                        </tr>
                        <tr>
                          <td>
                            <span className="pvh-avatar">ZB</span>Zainab B.
                          </td>
                          <td>672</td>
                          <td>3</td>
                          <td>₦1,110,000</td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                  <div className="pvh-mock-foot">
                    <div>
                      <span>Clicks</span>
                      <b>4,812</b>
                    </div>
                    <div>
                      <span>Sales</span>
                      <b>32</b>
                    </div>
                    <div>
                      <span>Conversion</span>
                      <b>0.7%</b>
                    </div>
                  </div>
                </div>
              </div>
            </div>
            <div className="col-lg-6 order-lg-1">
              <div className="pe-lg-5">
                <h3>See every click and every sale</h3>
                <p>
                  Each affiliate gets their own link. When someone buys through it, the sale is credited to the right person automatically,
                  even if they come back days later.
                </p>
                <ul className="pv-checks">
                  <li>
                    <i className="fa-regular fa-check"></i>Clicks, sales and revenue per affiliate
                  </li>
                  <li>
                    <i className="fa-regular fa-check"></i>Works with PennyVault Installments plans
                  </li>
                  <li>
                    <i className="fa-regular fa-check"></i>Spot your best partners at a glance
                  </li>
                </ul>
              </div>
            </div>
          </div>

          {/* row 3: payouts */}
          <div className="row g-5 align-items-center pv-feature">
            <div className="col-lg-6">
              <div className="pv-feature-panel wow fadeInUp">
                <div className="pvh-mock">
                  <div className="pvh-mock-head">
                    <div>
                      <b>Payout batch</b>
                      <span className="d-block pv-calc-small mb-0">Friday, 15 Nov</span>
                    </div>
                    <span className="pv-tag amber">Ready</span>
                  </div>
                  <ul className="pvh-payouts">
                    <li>
                      <span>
                        <span className="pvh-avatar">TA</span>Tunde A.
                      </span>
                      <b>₦259,000</b>
                    </li>
                    <li>
                      <span>
                        <span className="pvh-avatar">AO</span>Amaka O.
                      </span>
                      <b>₦166,500</b>
                    </li>
                    <li>
                      <span>
                        <span className="pvh-avatar">KM</span>Kofi M.
                      </span>
                      <b>₦111,000</b>
                    </li>
                    <li>
                      <span>
                        <span className="pvh-avatar">ZB</span>Zainab B.
                      </span>
                      <b>₦55,500</b>
                    </li>
                  </ul>
                  <div className="pvh-payout-total">
                    <span>Total</span>
                    <b>₦592,000</b>
                  </div>
                  <div className="pvh-join-btn">
                    <i className="fa-regular fa-lock me-2"></i>Pay 4 affiliates via Paystack
                  </div>
                </div>
              </div>
            </div>
            <div className="col-lg-6">
              <div className="ps-lg-5">
                <h3>Pay everyone in one go</h3>
                <p>
                  Commissions add up as sales come in. When it&apos;s payout day, review the list and pay every affiliate straight to their
                  bank in one click.
                </p>
                <ul className="pv-checks">
                  <li>
                    <i className="fa-regular fa-check"></i>Weekly or monthly payout schedule
                  </li>
                  <li>
                    <i className="fa-regular fa-check"></i>Hold commission until a refund window passes
                  </li>
                  <li>
                    <i className="fa-regular fa-check"></i>Every payout recorded in Harjota as a cost
                  </li>
                </ul>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* two sides */}
      <section className="bg-light">
        <div className="container">
          <div className="row g-4 justify-content-center">
            <div className="col-lg-7 text-center">
              <div className="subtitle wow fadeInUp">Two Sides, One Widget</div>
              <h2 className="wow fadeInUp" data-wow-delay=".2s">
                Built for you and for the people selling for you
              </h2>
            </div>
          </div>
          <div className="row g-4">
            <div className="col-lg-6">
              <div className="pvh-product wow fadeInUp">
                <div className="pvh-product-head">
                  <span className="pvh-product-icon">
                    <i className="fa-regular fa-briefcase"></i>
                  </span>
                </div>
                <div className="pvh-eyebrow">Business dashboard</div>
                <h3>For your business</h3>
                <p>Everything to run the program from the PennyVault dashboard you already use.</p>
                <ul className="pv-checks mb-0">
                  <li>
                    <i className="fa-regular fa-check"></i>Approve, pause or remove affiliates
                  </li>
                  <li>
                    <i className="fa-regular fa-check"></i>Set commission per product or per affiliate
                  </li>
                  <li>
                    <i className="fa-regular fa-check"></i>See which affiliates bring real buyers
                  </li>
                  <li>
                    <i className="fa-regular fa-check"></i>Pay commissions and export records
                  </li>
                </ul>
              </div>
            </div>
            <div className="col-lg-6">
              <div className="pvh-product pvh-product-dark wow fadeInUp" data-wow-delay=".15s">
                <div className="pvh-product-head">
                  <span className="pvh-product-icon">
                    <i className="fa-regular fa-user"></i>
                  </span>
                </div>
                <div className="pvh-eyebrow">Affiliate portal</div>
                <h3>For your affiliates</h3>
                <p>A simple portal on their phone. No app to install and no password to remember.</p>
                <ul className="pv-checks mb-0">
                  <li>
                    <i className="fa-regular fa-check"></i>Their own link, ready to share
                  </li>
                  <li>
                    <i className="fa-regular fa-check"></i>Live clicks, sales and earnings
                  </li>
                  <li>
                    <i className="fa-regular fa-check"></i>Sign in with a one-time code
                  </li>
                  <li>
                    <i className="fa-regular fa-check"></i>Commission paid straight to their bank
                  </li>
                </ul>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* how it works */}
      <section id="how-it-works">
        <div className="container">
          <div className="row g-4 justify-content-center">
            <div className="col-lg-6 text-center">
              <div className="subtitle wow fadeInUp">How It Works</div>
              <h2 className="wow fadeInUp" data-wow-delay=".2s">
                Your program, live in an afternoon
              </h2>
            </div>
          </div>
          <div className="row g-4">
            <div className="col-lg-3 col-sm-6">
              <div className="wow fadeInUp">
                <h3 className="fs-48 id-color mb-2">01</h3>
                <h4>Set your commission</h4>
                <p>A percentage or a fixed amount per sale.</p>
              </div>
            </div>
            <div className="col-lg-3 col-sm-6">
              <div className="wow fadeInUp" data-wow-delay=".2s">
                <h3 className="fs-48 id-color mb-2">02</h3>
                <h4>Paste the script</h4>
                <p>The same PennyVault script tag tracks every referred sale.</p>
              </div>
            </div>
            <div className="col-lg-3 col-sm-6">
              <div className="wow fadeInUp" data-wow-delay=".4s">
                <h3 className="fs-48 id-color mb-2">03</h3>
                <h4>Invite affiliates</h4>
                <p>Share your sign-up page and approve who joins.</p>
              </div>
            </div>
            <div className="col-lg-3 col-sm-6">
              <div className="wow fadeInUp" data-wow-delay=".6s">
                <h3 className="fs-48 id-color mb-2">04</h3>
                <h4>Pay on results</h4>
                <p>Commission is only paid on sales that went through.</p>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* commission models */}
      <section className="bg-light">
        <div className="container">
          <div className="row g-4 justify-content-center">
            <div className="col-lg-7 text-center">
              <div className="subtitle wow fadeInUp">Commission Rules</div>
              <h2 className="wow fadeInUp" data-wow-delay=".2s">
                Reward partners the way that makes sense for you
              </h2>
            </div>
          </div>
          <div className="row g-4">
            <div className="col-lg-4">
              <div className="pvh-tile pvh-tile-white wow fadeInUp">
                <i className="fa-regular fa-percent"></i>
                <h4>Percentage of sale</h4>
                <p>For example, 5% of every order an affiliate brings in.</p>
              </div>
            </div>
            <div className="col-lg-4">
              <div className="pvh-tile pvh-tile-white wow fadeInUp" data-wow-delay=".1s">
                <i className="fa-regular fa-tag"></i>
                <h4>Fixed amount</h4>
                <p>A set fee per sale, such as ₦10,000 for every car test drive that turns into a purchase.</p>
              </div>
            </div>
            <div className="col-lg-4">
              <div className="pvh-tile pvh-tile-white wow fadeInUp" data-wow-delay=".2s">
                <i className="fa-regular fa-calendar-check"></i>
                <h4>Per installment</h4>
                <p>Selling on an installment plan? Pay commission as each installment is collected, not all upfront.</p>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* integration */}
      <section>
        <div className="container">
          <div className="row g-5 align-items-center justify-content-between">
            <div className="col-lg-5">
              <div className="subtitle wow fadeInUp">Integration</div>
              <h2 className="wow fadeInUp" data-wow-delay=".2s">
                Already using PennyVault? You&apos;re set up.
              </h2>
              <p>
                Affiliates runs on the same script tag as every other PennyVault product. Turn it on in your dashboard and referral tracking
                starts on every page the script is on.
              </p>
              <Link className="btn-main btn-outline fx-slide" href="/docs">
                <span>Read the Docs</span>
              </Link>
            </div>
            <div className="col-lg-6">
              <CopyCode code={widgetSnippet()} />
            </div>
          </div>
        </div>
      </section>

      {/* CTA */}
      <section className="section-dark text-light relative overflow-hidden jarallax">
        <img src="/images/background/2.webp" className="jarallax-img" alt="" />
        <div className="sw-overlay op-7"></div>
        <div className="container relative z-2">
          <div className="row justify-content-center text-center">
            <div className="col-lg-7">
              <h2 className="wow fadeInUp">Launch your affiliate program on PennyVault today</h2>
              <p className="wow fadeInUp" data-wow-delay=".2s">
                Set up your program in a few minutes and invite your first affiliates today.
              </p>
              <div className="d-flex flex-wrap gap-3 justify-content-center mt-4 wow fadeInUp" data-wow-delay=".4s">
                <Link className="btn-main fx-slide" href="/onboarding?product=affiliates">
                  <span>Start Free Trial</span>
                </Link>
                <Link className="btn-main btn-line fx-slide" href="/#products">
                  <span>See All Products</span>
                </Link>
              </div>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
