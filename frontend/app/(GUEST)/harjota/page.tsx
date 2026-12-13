import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: { absolute: "PennyVault Harjota - Weekly Profit and Loss Across Every Sales Outlet" },
  description:
    "PennyVault Harjota - one source of truth for your business. Bring every sales outlet together and know each week if you made a profit.",
};

export default function HarjotaPage() {
  return (
    <>
      {/* hero */}
      <section id="section-hero" className="pv-hero pvh-hero">
        <div className="container">
          <div className="row g-5 align-items-start">
            <div className="col-lg-6 pv-hero-text">
              <div className="subtitle wow fadeInUp">PennyVault Harjota</div>
              <h1 className="wow fadeInUp" data-wow-delay=".2s">
                Know every week if your business <span className="id-color">made money</span>
              </h1>
              <p className="lead wow fadeInUp" data-wow-delay=".4s">
                Harjota brings sales from your shop, website, social pages and PennyVault together with your costs. Every Monday you get one
                clear answer: profit or loss, and which outlet made the difference.
              </p>
              <div className="d-flex flex-wrap align-items-center gap-4 mt-4 wow fadeInUp" data-wow-delay=".6s">
                <Link className="btn-main fx-slide" href="/onboarding?product=harjota">
                  <span>Start Free Trial</span>
                </Link>
                <a className="pv-textlink" href="#how-it-works">
                  See how it works <i className="fa-regular fa-arrow-right"></i>
                </a>
              </div>
              <ul className="pv-points wow fadeInUp" data-wow-delay=".8s">
                <li>
                  <i className="fa-regular fa-check id-color"></i>Every outlet in one place
                </li>
                <li>
                  <i className="fa-regular fa-check id-color"></i>Weekly profit and loss
                </li>
                <li>
                  <i className="fa-regular fa-check id-color"></i>No accounting skills needed
                </li>
              </ul>
            </div>

            {/* hero visual: weekly report window (illustrative figures) */}
            <div className="col-lg-6">
              <div className="pvh-visual pvh-visual-window">
                <div className="pvh-window pvh-dark-ui wow fadeIn">
                  <div className="pvh-window-bar">
                    <i></i>
                    <i></i>
                    <i></i>
                    <span>Harjota &middot; Week 45</span>
                  </div>
                  <div className="pvh-window-body">
                    <div className="d-flex justify-content-between align-items-start mb-3">
                      <div>
                        <div className="pv-calc-small">Net profit this week</div>
                        <div className="pvh-big">₦2,480,000</div>
                      </div>
                      <span className="pvh-delta up">
                        <i className="fa-regular fa-arrow-trend-up"></i> 12%
                      </span>
                    </div>

                    <div className="pvh-chart" aria-hidden="true">
                      <div>
                        <i style={{ height: "52%" }}></i>
                        <b style={{ height: "34%" }}></b>
                        <span>Mon</span>
                      </div>
                      <div>
                        <i style={{ height: "64%" }}></i>
                        <b style={{ height: "40%" }}></b>
                        <span>Tue</span>
                      </div>
                      <div>
                        <i style={{ height: "48%" }}></i>
                        <b style={{ height: "38%" }}></b>
                        <span>Wed</span>
                      </div>
                      <div>
                        <i style={{ height: "78%" }}></i>
                        <b style={{ height: "44%" }}></b>
                        <span>Thu</span>
                      </div>
                      <div>
                        <i style={{ height: "92%" }}></i>
                        <b style={{ height: "50%" }}></b>
                        <span>Fri</span>
                      </div>
                      <div>
                        <i style={{ height: "84%" }}></i>
                        <b style={{ height: "42%" }}></b>
                        <span>Sat</span>
                      </div>
                      <div>
                        <i style={{ height: "40%" }}></i>
                        <b style={{ height: "30%" }}></b>
                        <span>Sun</span>
                      </div>
                    </div>
                    <div className="pvh-legend">
                      <span>
                        <i className="rev"></i>Revenue
                      </span>
                      <span>
                        <i className="cost"></i>Costs
                      </span>
                    </div>

                    <ul className="pvh-outlets">
                      <li>
                        <span>
                          <i className="fa-regular fa-store"></i>Lekki showroom
                        </span>
                        <b>₦1,380,000</b>
                      </li>
                      <li>
                        <span>
                          <i className="fa-regular fa-globe"></i>Website
                        </span>
                        <b>₦950,000</b>
                      </li>
                      <li>
                        <span>
                          <i className="fa-brands fa-instagram"></i>Instagram &amp; WhatsApp
                        </span>
                        <b>₦340,000</b>
                      </li>
                    </ul>
                  </div>
                </div>

                <div className="pv-float pvh-float-a">
                  <div className="pv-chip-card wow fadeInUp" data-wow-delay=".6s">
                    <span className="pv-chip-icon">
                      <i className="fa-regular fa-envelope-open-text"></i>
                    </span>
                    <div>
                      <b>Monday report is ready</b>
                      <span>Profit up 12% on last week</span>
                    </div>
                  </div>
                </div>

                <div className="pv-float pvh-float-b">
                  <div className="pv-chip-card wow fadeInUp" data-wow-delay=".9s">
                    <span className="pv-chip-icon pvh-icon-red">
                      <i className="fa-regular fa-triangle-exclamation"></i>
                    </span>
                    <div>
                      <b>Ikeja stall lost ₦190,000</b>
                      <span>3rd week in a row</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* the problem */}
      <section className="bg-light">
        <div className="container">
          <div className="row g-4 justify-content-center">
            <div className="col-lg-7 text-center">
              <div className="subtitle wow fadeInUp">The Problem</div>
              <h2 className="wow fadeInUp" data-wow-delay=".2s">
                Sales everywhere, numbers nowhere
              </h2>
              <p className="lead wow fadeInUp" data-wow-delay=".4s">
                You sell in the shop, on Instagram, on WhatsApp and online. Each one keeps its own records, so nobody can say if the
                business is actually making money.
              </p>
            </div>
          </div>
          <div className="row g-4">
            <div className="col-lg-4">
              <div className="pvh-tile pvh-tile-white wow fadeInUp">
                <i className="fa-regular fa-shuffle"></i>
                <h4>Scattered records</h4>
                <p>POS receipts, bank alerts, notebooks and spreadsheets that never add up to one picture.</p>
              </div>
            </div>
            <div className="col-lg-4">
              <div className="pvh-tile pvh-tile-white wow fadeInUp" data-wow-delay=".1s">
                <i className="fa-regular fa-eye-slash"></i>
                <h4>Sales aren&apos;t profit</h4>
                <p>A busy week can still lose money once stock, rent, staff, transport and ads are paid.</p>
              </div>
            </div>
            <div className="col-lg-4">
              <div className="pvh-tile pvh-tile-white wow fadeInUp" data-wow-delay=".2s">
                <i className="fa-regular fa-hourglass-half"></i>
                <h4>Finding out too late</h4>
                <p>By the time the year-end accounts are done, a losing outlet has already cost you months.</p>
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
              <h2 className="wow fadeInUp">One source of truth for your business</h2>
              <p className="lead wow fadeInUp" data-wow-delay=".2s">
                Harjota does the adding up so you can spend Monday morning making decisions, not chasing numbers.
              </p>
            </div>
          </div>

          {/* row 1: connect outlets */}
          <div className="row g-5 align-items-center pv-feature">
            <div className="col-lg-6">
              <div className="pv-feature-panel pvh-panel-dark wow fadeInUp">
                <div className="pvh-mock pvh-dark-ui">
                  <div className="pvh-mock-head">
                    <b>Sales outlets</b>
                    <span className="pv-tag green">5 connected</span>
                  </div>
                  <div className="pvh-flow-sources">
                    <div className="pvh-src pv">
                      <i className="fa-regular fa-calendar-check"></i>
                      <b>PennyVault Installments</b>
                      <span>Auto</span>
                    </div>
                    <div className="pvh-src pv">
                      <i className="fa-regular fa-user-group"></i>
                      <b>PennyVault Affiliates</b>
                      <span>Auto</span>
                    </div>
                    <div className="pvh-src">
                      <i className="fa-regular fa-store"></i>
                      <b>Lekki showroom POS</b>
                      <span>Synced</span>
                    </div>
                    <div className="pvh-src">
                      <i className="fa-regular fa-globe"></i>
                      <b>Website (Paystack)</b>
                      <span>Synced</span>
                    </div>
                    <div className="pvh-src">
                      <i className="fa-brands fa-whatsapp"></i>
                      <b>Instagram &amp; WhatsApp</b>
                      <span className="pvh-src-manual">Logged</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
            <div className="col-lg-6">
              <div className="ps-lg-5">
                <h3>Bring every outlet into one place</h3>
                <p>
                  Connect your Paystack account and PennyVault products and their sales arrive automatically. For outlets without a system,
                  like a market stall or WhatsApp orders, log the day&apos;s sales in seconds or upload a spreadsheet.
                </p>
                <ul className="pv-checks">
                  <li>
                    <i className="fa-regular fa-check"></i>Installments and Affiliates flow in automatically
                  </li>
                  <li>
                    <i className="fa-regular fa-check"></i>Import from Paystack, POS exports or spreadsheets
                  </li>
                  <li>
                    <i className="fa-regular fa-check"></i>Quick daily entry for cash and social sales
                  </li>
                </ul>
              </div>
            </div>
          </div>

          {/* row 2: costs */}
          <div className="row g-5 align-items-center pv-feature">
            <div className="col-lg-6 order-lg-2">
              <div className="pv-feature-panel wow fadeInUp">
                <div className="pvh-mock">
                  <div className="pvh-mock-head">
                    <b>Costs this week</b>
                    <span className="pv-calc-small mb-0">₦3,940,000</span>
                  </div>
                  <ul className="pvh-costs">
                    <li>
                      <span>Stock</span>
                      <div>
                        <i style={{ width: "100%" }}></i>
                      </div>
                      <b>₦2,050,000</b>
                    </li>
                    <li>
                      <span>Staff</span>
                      <div>
                        <i style={{ width: "34%" }}></i>
                      </div>
                      <b>₦700,000</b>
                    </li>
                    <li>
                      <span>Rent</span>
                      <div>
                        <i style={{ width: "22%" }}></i>
                      </div>
                      <b>₦450,000</b>
                    </li>
                    <li>
                      <span>Transport</span>
                      <div>
                        <i style={{ width: "12%" }}></i>
                      </div>
                      <b>₦240,000</b>
                    </li>
                    <li>
                      <span>Ads</span>
                      <div>
                        <i style={{ width: "10%" }}></i>
                      </div>
                      <b>₦200,000</b>
                    </li>
                    <li>
                      <span>
                        Affiliates <em className="pvh-auto">Auto</em>
                      </span>
                      <div>
                        <i style={{ width: "15%" }}></i>
                      </div>
                      <b>₦300,000</b>
                    </li>
                  </ul>
                </div>
              </div>
            </div>
            <div className="col-lg-6 order-lg-1">
              <div className="pe-lg-5">
                <h3>See real profit, not just sales</h3>
                <p>
                  Record your costs once. Regular costs like rent and salaries repeat on their own, so each week&apos;s profit reflects what
                  you really spent.
                </p>
                <ul className="pv-checks">
                  <li>
                    <i className="fa-regular fa-check"></i>Simple cost categories, no accounting terms
                  </li>
                  <li>
                    <i className="fa-regular fa-check"></i>Repeat regular costs automatically
                  </li>
                  <li>
                    <i className="fa-regular fa-check"></i>Affiliate commissions and payment fees added for you
                  </li>
                </ul>
              </div>
            </div>
          </div>

          {/* row 3: weekly verdict */}
          <div className="row g-5 align-items-center pv-feature">
            <div className="col-lg-6">
              <div className="pvh-report pvh-report-solid wow fadeInUp">
                <div className="pvh-mock-head">
                  <div>
                    <b>Weekly report</b>
                    <span className="d-block pvh-muted">4 Nov to 10 Nov</span>
                  </div>
                  <div className="pvh-verdict up">
                    <i className="fa-regular fa-circle-check"></i> Profit
                  </div>
                </div>
                <div className="row g-3 mb-4">
                  <div className="col-4">
                    <div className="pvh-kpi">
                      <span>Revenue</span>
                      <b>₦6.42m</b>
                    </div>
                  </div>
                  <div className="col-4">
                    <div className="pvh-kpi">
                      <span>Costs</span>
                      <b>₦3.94m</b>
                    </div>
                  </div>
                  <div className="col-4">
                    <div className="pvh-kpi hl">
                      <span>Net profit</span>
                      <b>₦2.48m</b>
                    </div>
                  </div>
                </div>
                <div className="pv-table-wrap">
                  <table className="pv-table pvh-table">
                    <thead>
                      <tr>
                        <th>Outlet</th>
                        <th>Revenue</th>
                        <th>Profit</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td>Lekki showroom</td>
                        <td>₦3,100,000</td>
                        <td className="pos">+₦1,380,000</td>
                      </tr>
                      <tr>
                        <td>Website (Installments)</td>
                        <td>₦1,640,000</td>
                        <td className="pos">+₦950,000</td>
                      </tr>
                      <tr>
                        <td>Instagram &amp; WhatsApp</td>
                        <td>₦1,060,000</td>
                        <td className="pos">+₦340,000</td>
                      </tr>
                      <tr>
                        <td>Ikeja market stall</td>
                        <td>₦620,000</td>
                        <td className="neg">−₦190,000</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
                <div className="pvh-alert">
                  <i className="fa-regular fa-triangle-exclamation"></i>Ikeja market stall lost money for the 3rd week in a row.
                </div>
              </div>
            </div>
            <div className="col-lg-6">
              <div className="ps-lg-5">
                <h3>One clear answer every Monday</h3>
                <p>
                  Your weekly report lands in your inbox and dashboard. It shows whether you made a profit, how that compares with last
                  week, and which outlet is helping or hurting.
                </p>
                <ul className="pv-checks">
                  <li>
                    <i className="fa-regular fa-check"></i>Profit or loss for the week, in plain words
                  </li>
                  <li>
                    <i className="fa-regular fa-check"></i>Outlet-by-outlet comparison
                  </li>
                  <li>
                    <i className="fa-regular fa-check"></i>Alerts when an outlet keeps losing money
                  </li>
                  <li>
                    <i className="fa-regular fa-check"></i>Export for your accountant at month end
                  </li>
                </ul>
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
              <h2 className="wow fadeInUp" data-wow-delay=".2s">
                Your first report in one week
              </h2>
            </div>
          </div>
          <div className="row g-4">
            <div className="col-lg-3 col-sm-6">
              <div className="wow fadeInUp">
                <h3 className="fs-48 id-color mb-2">01</h3>
                <h4>Add your outlets</h4>
                <p>Shops, website, social pages, market stalls. Name each one.</p>
              </div>
            </div>
            <div className="col-lg-3 col-sm-6">
              <div className="wow fadeInUp" data-wow-delay=".2s">
                <h3 className="fs-48 id-color mb-2">02</h3>
                <h4>Connect or log sales</h4>
                <p>Link Paystack and PennyVault, or enter daily sales by hand.</p>
              </div>
            </div>
            <div className="col-lg-3 col-sm-6">
              <div className="wow fadeInUp" data-wow-delay=".4s">
                <h3 className="fs-48 id-color mb-2">03</h3>
                <h4>Add your costs</h4>
                <p>Stock, rent, staff and the rest. Set regular ones once.</p>
              </div>
            </div>
            <div className="col-lg-3 col-sm-6">
              <div className="wow fadeInUp" data-wow-delay=".6s">
                <h3 className="fs-48 id-color mb-2">04</h3>
                <h4>Read your Monday report</h4>
                <p>Profit or loss, by outlet, every week.</p>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* who it's for */}
      <section>
        <div className="container">
          <div className="row g-4 justify-content-center">
            <div className="col-lg-7 text-center">
              <div className="subtitle wow fadeInUp">Who It&apos;s For</div>
              <h2 className="wow fadeInUp" data-wow-delay=".2s">
                For any business that sells in more than one place
              </h2>
            </div>
          </div>
          <div className="row g-4">
            <div className="col-lg-3 col-sm-6">
              <div className="pvh-tile wow fadeInUp">
                <i className="fa-regular fa-shop"></i>
                <h4>Retail chains</h4>
                <p>Compare branches side by side and see which one is pulling its weight.</p>
              </div>
            </div>
            <div className="col-lg-3 col-sm-6">
              <div className="pvh-tile wow fadeInUp" data-wow-delay=".1s">
                <i className="fa-regular fa-utensils"></i>
                <h4>Restaurants</h4>
                <p>Dine-in, takeaway and delivery apps in one weekly figure.</p>
              </div>
            </div>
            <div className="col-lg-3 col-sm-6">
              <div className="pvh-tile wow fadeInUp" data-wow-delay=".2s">
                <i className="fa-regular fa-mobile-screen"></i>
                <h4>Social sellers</h4>
                <p>Instagram, WhatsApp and pop-up markets without the guesswork.</p>
              </div>
            </div>
            <div className="col-lg-3 col-sm-6">
              <div className="pvh-tile wow fadeInUp" data-wow-delay=".3s">
                <i className="fa-regular fa-car"></i>
                <h4>High-ticket merchants</h4>
                <p>Showroom sales plus installment plans, counted as the money comes in.</p>
              </div>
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
              <h2 className="wow fadeInUp">Stop guessing. Know your numbers every week.</h2>
              <p className="wow fadeInUp" data-wow-delay=".2s">
                Add your outlets in a few minutes and get your first weekly report next week.
              </p>
              <div className="d-flex flex-wrap gap-3 justify-content-center mt-4 wow fadeInUp" data-wow-delay=".4s">
                <Link className="btn-main fx-slide" href="/onboarding?product=harjota">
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
