import type { Metadata } from "next";
import LoginForm from "@/components/auth/login-form";

export const metadata: Metadata = { title: "Sign In" };

export default function LoginPage() {
  return (
    <section className="pv-page-hero">
      <div className="container">
        <div className="row g-5 align-items-center">
          <div className="col-lg-6">
            <div className="subtitle wow fadeInUp">Sign In</div>
            <h1 className="wow fadeInUp" data-wow-delay=".2s">
              Welcome <span className="id-color">back</span>
            </h1>
            <p className="lead wow fadeInUp" data-wow-delay=".4s">
              Sign in to manage your PennyVault products, payouts and settings.
            </p>
            <div className="pv-feature-panel mt-4 d-none d-lg-block wow fadeInUp" data-wow-delay=".5s">
              <img src="/images/misc/s1.webp" alt="Furnished living room" style={{ height: 280 }} />
            </div>
          </div>
          <div className="col-lg-5 offset-lg-1">
            <LoginForm />
          </div>
        </div>
      </div>
    </section>
  );
}
