import Link from "next/link";

export default function Footer() {
  return (
    <footer className="section-dark">
      <div className="container">
        <div className="row g-5">
          <div className="col-lg-4">
            <Link href="/" className="pv-logo">
              Penny<span>Vault</span>
            </Link>
            <div className="spacer-single"></div>
            <p className="fs-16 mb-3">
              Financial intelligence for growing businesses.
              <br />A Harlero Systems product.
            </p>
            <p className="mb-0">
              <i className="icon_mail id-color me-2"></i>hello@pennyvault.com
            </p>
          </div>

          <div className="col-lg-2 col-sm-4">
            <h5 className="pvh-foot-title">Products</h5>
            <ul className="pvh-foot-links">
              <li><Link href="/installments">Installments</Link></li>
              <li><Link href="/affiliates">Affiliates</Link></li>
              <li><Link href="/harjota">Harjota</Link></li>
            </ul>
          </div>

          <div className="col-lg-2 col-sm-4">
            <h5 className="pvh-foot-title">Developers</h5>
            <ul className="pvh-foot-links">
              <li><Link href="/docs">Integration docs</Link></li>
              <li><Link href="/pricing">Pricing</Link></li>
              <li><Link href="/login">Sign in</Link></li>
              <li><Link href="/contact">Contact us</Link></li>
            </ul>
          </div>

          <div className="col-lg-4 col-sm-4">
            <h5 className="pvh-foot-title">Payments</h5>
            <p className="mb-2">All payments are processed by Paystack and settle to your own bank account.</p>
            {/* Customer portal (account.html) is not built yet */}
            <p className="mb-0">
              Paying in installments? <a href="#" className="id-color">Manage your plan</a>
            </p>
          </div>
        </div>
      </div>
      <div className="subfooter">
        <div className="container">
          <div className="row">
            <div className="col-md-6">Copyright 2026 - PennyVault by Harlero Systems</div>
            <div className="col-md-6 text-md-end">
              <div className="social-icons mb-sm-30 text-center">
                <a href="#" aria-label="X"><i className="fa-brands fa-x-twitter"></i></a>
                <a href="#" aria-label="Instagram"><i className="fa-brands fa-instagram"></i></a>
                <a href="#" aria-label="LinkedIn"><i className="fa-brands fa-linkedin-in"></i></a>
                <a href="#" aria-label="WhatsApp"><i className="fa-brands fa-whatsapp"></i></a>
              </div>
            </div>
          </div>
        </div>
      </div>
    </footer>
  );
}
