/** Same layout as the sign-in page: heading and photo on the left, form card on the right. */
export default function AuthCardPage({
  eyebrow,
  title,
  highlight,
  lead,
  children,
}: {
  eyebrow: string;
  title: string;
  highlight: string;
  lead: string;
  children: React.ReactNode;
}) {
  return (
    <section className="pv-page-hero">
      <div className="container">
        <div className="row g-5 align-items-center">
          <div className="col-lg-6">
            <div className="subtitle wow fadeInUp">{eyebrow}</div>
            <h1 className="wow fadeInUp" data-wow-delay=".2s">
              {title} <span className="id-color">{highlight}</span>
            </h1>
            <p className="lead wow fadeInUp" data-wow-delay=".4s">{lead}</p>
            <div className="pv-feature-panel mt-4 d-none d-lg-block wow fadeInUp" data-wow-delay=".5s">
              <img src="/images/misc/s1.webp" alt="Furnished living room" style={{ height: 280 }} />
            </div>
          </div>
          <div className="col-lg-5 offset-lg-1">
            <div className="pv-card pv-form-card wow fadeInUp">{children}</div>
          </div>
        </div>
      </div>
    </section>
  );
}
