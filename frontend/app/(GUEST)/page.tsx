import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  description:
    "PennyVault - installments, affiliate programs and weekly profit and loss tracking for growing businesses, in one account.",
};

export default function HomePage() {
  return (
    <>
      {/* hero */}
      <section id="section-hero" className="pv-hero pvh-hero">
        <div className="container">
          <div className="row g-5 align-items-start">

            <div className="col-lg-6 pv-hero-text">
              <div className="subtitle wow fadeInUp">Financial intelligence for growing businesses</div>
              <h1 className="wow fadeInUp" data-wow-delay=".2s">Sell more, grow faster and <span className="id-color">know your numbers</span></h1>
              <p className="lead wow fadeInUp" data-wow-delay=".4s">PennyVault puts three tools in one account: installment payments for big-ticket sales, a no-code affiliate program, and Harjota, a weekly profit and loss report across every place you sell.</p>
              <div className="d-flex flex-wrap align-items-center gap-4 mt-4 wow fadeInUp" data-wow-delay=".6s">
                <Link className="btn-main fx-slide" href="/onboarding"><span>Start Free Trial</span></Link>
                <a className="pv-textlink" href="#products">Explore the products <i className="fa-regular fa-arrow-right"></i></a>
              </div>
              <ul className="pv-points wow fadeInUp" data-wow-delay=".8s">
                <li><i className="fa-regular fa-check id-color"></i>One account</li>
                <li><i className="fa-regular fa-check id-color"></i>Paystack settlement</li>
                <li><i className="fa-regular fa-check id-color"></i>Free sandbox testing</li>
              </ul>
            </div>

            {/* hero visual: photo + floating product cards (illustrative figures) */}
            <div className="col-lg-6">
              <div className="pvh-visual">
                <img src="/images/pv/hero-home.webp" className="pvh-hero-img wow fadeIn" alt="Business owner paying with a card on their phone" />

                {/* Installments */}
                <div className="pv-float pvh-float-a">
                  <div className="pv-chip-card wow fadeInUp" data-wow-delay=".5s">
                    <span className="pv-chip-icon"><i className="fa-regular fa-calendar-check"></i></span>
                    <div><b>Installment paid &middot; ₦250,000</b><span>Plan 2 of 4 &middot; Settled via Paystack</span></div>
                  </div>
                </div>

                {/* Affiliates */}
                <div className="pv-float pvh-float-b">
                  <div className="pv-chip-card wow fadeInUp" data-wow-delay=".8s">
                    <span className="pv-chip-icon pvh-icon-amber"><i className="fa-regular fa-user-group"></i></span>
                    <div><b>Affiliate sale &middot; ₦18,500</b><span>Commission paid to Tunde A.</span></div>
                  </div>
                </div>

                {/* Harjota */}
                <div className="pv-float pvh-float-c">
                  <div className="pvh-mini wow fadeInUp" data-wow-delay="1.1s">
                    <div className="pvh-mini-head">
                      <span className="pvh-mini-icon"><i className="fa-regular fa-chart-line"></i></span>
                      <span>Harjota &middot; this week</span>
                    </div>
                    <div className="pv-calc-small">Net profit</div>
                    <div className="d-flex align-items-baseline gap-2">
                      <div className="pvh-mini-big">₦2.48m</div>
                      <span className="pvh-delta up"><i className="fa-regular fa-arrow-trend-up"></i> 12%</span>
                    </div>
                    <div className="pvh-mini-bars" aria-hidden="true">
                      <i style={{ height: "45%" }}></i><i style={{ height: "60%" }}></i><i style={{ height: "40%" }}></i><i style={{ height: "72%" }}></i><i style={{ height: "95%" }}></i><i style={{ height: "80%" }}></i><i style={{ height: "35%" }}></i>
                    </div>
                  </div>
                </div>
              </div>
            </div>

          </div>
        </div>
      </section>

      {/* products */}
      <section id="products">
        <div className="container">
          <div className="row g-4 justify-content-center mb-2">
            <div className="col-lg-7 text-center">
              <div className="subtitle wow fadeInUp">The Products</div>
              <h2 className="wow fadeInUp" data-wow-delay=".2s">Three products, one account</h2>
              <p className="lead wow fadeInUp" data-wow-delay=".4s">Start with the one you need today. Switch on the others from the same dashboard when you&apos;re ready.</p>
            </div>
          </div>

          <div className="row g-4">
            {/* installments */}
            <div className="col-lg-4">
              <div className="pvh-product wow fadeInUp">
                <div className="pvh-product-head">
                  <span className="pvh-product-icon"><i className="fa-regular fa-calendar-check"></i></span>
                  <span className="pvh-badge live">Live</span>
                </div>
                <div className="pvh-eyebrow">PennyVault</div>
                <h3>Installments</h3>
                <p className="pvh-tagline">Sell big-ticket items on 3 to 6-month payment plans.</p>
                <p>Customers pick a plan on your product page and pay the first installment today. The rest is collected automatically each month.</p>
                <ul className="pv-checks">
                  <li><i className="fa-regular fa-check"></i>One script tag, no code</li>
                  <li><i className="fa-regular fa-check"></i>Passwordless checkout</li>
                  <li><i className="fa-regular fa-check"></i>Paystack split settlement</li>
                </ul>
                <Link className="pv-textlink mt-auto" href="/installments">Explore Installments <i className="fa-regular fa-arrow-right"></i></Link>
              </div>
            </div>

            {/* affiliates */}
            <div className="col-lg-4">
              <div className="pvh-product wow fadeInUp" data-wow-delay=".15s">
                <div className="pvh-product-head">
                  <span className="pvh-product-icon"><i className="fa-regular fa-user-group"></i></span>
                  <span className="pvh-badge live">Live</span>
                </div>
                <div className="pvh-eyebrow">PennyVault</div>
                <h3>Affiliates</h3>
                <p className="pvh-tagline">Run your own affiliate program without writing code.</p>
                <p>Sign up affiliates, give them tracked links, see every sale they bring in and pay their commission, all from one widget.</p>
                <ul className="pv-checks">
                  <li><i className="fa-regular fa-check"></i>Affiliate sign-up page</li>
                  <li><i className="fa-regular fa-check"></i>Click and sale tracking</li>
                  <li><i className="fa-regular fa-check"></i>Commission payouts</li>
                </ul>
                <Link className="pv-textlink mt-auto" href="/affiliates">Explore Affiliates <i className="fa-regular fa-arrow-right"></i></Link>
              </div>
            </div>

            {/* harjota */}
            <div className="col-lg-4">
              <div className="pvh-product pvh-product-dark wow fadeInUp" data-wow-delay=".3s">
                <div className="pvh-product-head">
                  <span className="pvh-product-icon"><i className="fa-regular fa-chart-line"></i></span>
                  <span className="pvh-badge live">Live</span>
                </div>
                <div className="pvh-eyebrow">PennyVault</div>
                <h3>Harjota</h3>
                <p className="pvh-tagline">Know every week if your business made a profit.</p>
                <p>Bring sales from your shop, website, social pages and PennyVault into one report, with your costs, so the numbers finally add up.</p>
                <ul className="pv-checks">
                  <li><i className="fa-regular fa-check"></i>Every sales outlet in one place</li>
                  <li><i className="fa-regular fa-check"></i>Weekly profit and loss</li>
                  <li><i className="fa-regular fa-check"></i>Spot outlets losing money</li>
                </ul>
                <Link className="pv-textlink mt-auto" href="/harjota">Explore Harjota <i className="fa-regular fa-arrow-right"></i></Link>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* platform: how the three connect */}
      <section id="platform" className="bg-light">
        <div className="container">
          <div className="row g-5 align-items-center">
            <div className="col-lg-5">
              <div className="subtitle wow fadeInUp">Better Together</div>
              <h2 className="wow fadeInUp" data-wow-delay=".2s">Every sale ends up in one report</h2>
              <p className="lead wow fadeInUp" data-wow-delay=".4s">Installments help you close the sale. Affiliates bring in new buyers. Harjota adds it all up with the rest of your outlets and shows what you actually kept.</p>
              <ul className="pv-checks wow fadeInUp" data-wow-delay=".5s">
                <li><i className="fa-regular fa-check"></i>Installment payments appear in Harjota automatically</li>
                <li><i className="fa-regular fa-check"></i>Affiliate commissions are counted as a cost</li>
                <li><i className="fa-regular fa-check"></i>Add your other outlets in a few clicks</li>
              </ul>
            </div>

            <div className="col-lg-7">
              <div className="pvh-flow wow fadeInUp">
                <div className="pvh-flow-sources">
                  <div className="pvh-src pv"><i className="fa-regular fa-calendar-check"></i><b>Installments</b><span>Sell</span></div>
                  <div className="pvh-src pv"><i className="fa-regular fa-user-group"></i><b>Affiliates</b><span>Grow</span></div>
                  <div className="pvh-src"><i className="fa-regular fa-store"></i><b>Shop &amp; POS</b></div>
                  <div className="pvh-src"><i className="fa-regular fa-globe"></i><b>Website</b></div>
                  <div className="pvh-src"><i className="fa-brands fa-whatsapp"></i><b>Social &amp; WhatsApp</b></div>
                </div>

                <div className="pvh-flow-arrow" aria-hidden="true"><i className="fa-regular fa-arrow-right"></i></div>

                <div className="pvh-flow-result">
                  <span className="pvh-product-icon"><i className="fa-regular fa-chart-line"></i></span>
                  <div className="pvh-eyebrow mt-3">Harjota</div>
                  <h4>Know</h4>
                  <p className="mb-3">One weekly answer: did we make money?</p>
                  <div className="pvh-verdict up"><i className="fa-regular fa-circle-check"></i> Profit this week</div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* affiliates spotlight */}
      <section id="affiliates">
        <div className="container">
          <div className="row g-5 align-items-center pv-feature">
            <div className="col-lg-6 order-lg-2">
              <div className="ps-lg-4">
                <div className="subtitle wow fadeInUp">PennyVault Affiliates</div>
                <h2 className="wow fadeInUp" data-wow-delay=".2s">Let other people sell for you</h2>
                <p className="lead">Turn customers, creators and agents into a sales team you only pay when they deliver.</p>

                <div className="row g-4 mt-1">
                  <div className="col-sm-6">
                    <h4 className="pvh-side-title"><i className="fa-regular fa-briefcase"></i>For your business</h4>
                    <ul className="pv-checks">
                      <li><i className="fa-regular fa-check"></i><span>Approve who joins</span></li>
                      <li><i className="fa-regular fa-check"></i><span>Set commission rules</span></li>
                      <li><i className="fa-regular fa-check"></i><span>Pay everyone in one go</span></li>
                    </ul>
                  </div>
                  <div className="col-sm-6">
                    <h4 className="pvh-side-title"><i className="fa-regular fa-user"></i>For your affiliates</h4>
                    <ul className="pv-checks">
                      <li><i className="fa-regular fa-check"></i><span>Their own tracked link</span></li>
                      <li><i className="fa-regular fa-check"></i><span>Live clicks and earnings</span></li>
                      <li><i className="fa-regular fa-check"></i><span>Paid straight to their bank</span></li>
                    </ul>
                  </div>
                </div>
                <Link className="btn-main fx-slide mt-2" href="/onboarding?product=affiliates"><span>Start Free Trial</span></Link>
              </div>
            </div>

            {/* illustrative affiliate dashboard */}
            <div className="col-lg-6 order-lg-1">
              <div className="pv-feature-panel wow fadeInUp">
                <div className="pvh-mock">
                  <div className="pvh-mock-head">
                    <b>Top affiliates</b>
                    <span className="pv-tag green">This month</span>
                  </div>
                  <div className="pv-table-wrap">
                    <table className="pv-table pvh-table">
                      <thead>
                        <tr><th>Affiliate</th><th>Sales</th><th>Commission</th><th>Status</th></tr>
                      </thead>
                      <tbody>
                        <tr><td><span className="pvh-avatar">TA</span>Tunde A.</td><td>14</td><td>₦259,000</td><td><span className="pv-tag green">Paid</span></td></tr>
                        <tr><td><span className="pvh-avatar">AO</span>Amaka O.</td><td>9</td><td>₦166,500</td><td><span className="pv-tag green">Paid</span></td></tr>
                        <tr><td><span className="pvh-avatar">KM</span>Kofi M.</td><td>6</td><td>₦111,000</td><td><span className="pv-tag amber">Due Fri</span></td></tr>
                        <tr><td><span className="pvh-avatar">ZB</span>Zainab B.</td><td>3</td><td>₦55,500</td><td><span className="pv-tag amber">Due Fri</span></td></tr>
                      </tbody>
                    </table>
                  </div>
                  <div className="pvh-mock-foot">
                    <div><span>Clicks</span><b>4,812</b></div>
                    <div><span>Sales</span><b>32</b></div>
                    <div><span>Revenue</span><b>₦5.9m</b></div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* harjota spotlight */}
      <section id="harjota" className="section-dark text-light pvh-dark">
        <div className="container">
          <div className="row g-5 align-items-center">
            <div className="col-lg-5">
              <div className="subtitle wow fadeInUp">PennyVault Harjota</div>
              <h2 className="wow fadeInUp" data-wow-delay=".2s">One source of truth for your business, every week</h2>
              <p className="lead wow fadeInUp" data-wow-delay=".4s">Most businesses sell in many places and only find out at the end of the year whether they made money. Harjota tells you every Monday.</p>
              <ul className="pv-checks pvh-checks-dark">
                <li><i className="fa-regular fa-check"></i>Connect shops, websites, social pages and bank accounts</li>
                <li><i className="fa-regular fa-check"></i>Record costs once and see real profit, not just sales</li>
                <li><i className="fa-regular fa-check"></i>Compare outlets and see which ones lose money</li>
                <li><i className="fa-regular fa-check"></i>Weekly summary by email, export for your accountant</li>
              </ul>
              <Link className="btn-main fx-slide mt-2" href="/onboarding?product=harjota"><span>Start Free Trial</span></Link>
            </div>

            {/* illustrative weekly report */}
            <div className="col-lg-7">
              <div className="pvh-report wow fadeInUp">
                <div className="pvh-mock-head">
                  <div>
                    <b>Weekly report</b>
                    <span className="d-block pvh-muted">4 Nov to 10 Nov</span>
                  </div>
                  <div className="pvh-verdict up"><i className="fa-regular fa-circle-check"></i> Profit</div>
                </div>

                <div className="row g-3 mb-4">
                  <div className="col-4"><div className="pvh-kpi"><span>Revenue</span><b>₦6.42m</b></div></div>
                  <div className="col-4"><div className="pvh-kpi"><span>Costs</span><b>₦3.94m</b></div></div>
                  <div className="col-4"><div className="pvh-kpi hl"><span>Net profit</span><b>₦2.48m</b></div></div>
                </div>

                <div className="pv-table-wrap">
                  <table className="pv-table pvh-table">
                    <thead>
                      <tr><th>Outlet</th><th>Revenue</th><th>Costs</th><th>Profit</th></tr>
                    </thead>
                    <tbody>
                      <tr><td>Lekki showroom</td><td>₦3,100,000</td><td>₦1,720,000</td><td className="pos">+₦1,380,000</td></tr>
                      <tr><td>Website (Installments)</td><td>₦1,640,000</td><td>₦690,000</td><td className="pos">+₦950,000</td></tr>
                      <tr><td>Instagram &amp; WhatsApp</td><td>₦1,060,000</td><td>₦720,000</td><td className="pos">+₦340,000</td></tr>
                      <tr><td>Ikeja market stall</td><td>₦620,000</td><td>₦810,000</td><td className="neg">−₦190,000</td></tr>
                    </tbody>
                  </table>
                </div>
                <div className="pvh-alert"><i className="fa-regular fa-triangle-exclamation"></i>Ikeja market stall lost money for the 3rd week in a row.</div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* shared foundation */}
      <section>
        <div className="container">
          <div className="row g-4 justify-content-center">
            <div className="col-lg-7 text-center">
              <div className="subtitle wow fadeInUp">One Foundation</div>
              <h2 className="wow fadeInUp" data-wow-delay=".2s">Set up once, use everything</h2>
            </div>
          </div>
          <div className="row g-4">
            <div className="col-lg-3 col-sm-6">
              <div className="pvh-tile wow fadeInUp">
                <i className="fa-regular fa-id-card"></i>
                <h4>One sign-up</h4>
                <p>One business profile, one login and one team for all three products.</p>
              </div>
            </div>
            <div className="col-lg-3 col-sm-6">
              <div className="pvh-tile wow fadeInUp" data-wow-delay=".1s">
                <i className="fa-regular fa-code"></i>
                <h4>One script tag</h4>
                <p>Paste it once on Shopify, WordPress, Wix or your own site and turn widgets on from the dashboard.</p>
              </div>
            </div>
            <div className="col-lg-3 col-sm-6">
              <div className="pvh-tile wow fadeInUp" data-wow-delay=".2s">
                <i className="fa-regular fa-building-columns"></i>
                <h4>Paystack settlement</h4>
                <p>Money moves through Paystack and settles straight to your own bank account.</p>
              </div>
            </div>
            <div className="col-lg-3 col-sm-6">
              <div className="pvh-tile wow fadeInUp" data-wow-delay=".3s">
                <i className="fa-regular fa-flask"></i>
                <h4>Sandbox first</h4>
                <p>Test every product with fake money before anything goes live.</p>
              </div>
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
              <h2 className="wow fadeInUp">Start with one product. Add the rest when you&apos;re ready.</h2>
              <p className="wow fadeInUp" data-wow-delay=".2s">Create your account in 3 minutes and test everything in sandbox mode for free.</p>
              <div className="d-flex flex-wrap gap-3 justify-content-center mt-4 wow fadeInUp" data-wow-delay=".4s">
                <Link className="btn-main fx-slide" href="/onboarding"><span>Start Free Trial</span></Link>
                <Link className="btn-main btn-line fx-slide" href="/pricing"><span>See Pricing</span></Link>
              </div>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
