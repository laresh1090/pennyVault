import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import ContactForm from "@/components/contact/contact-form";

export const metadata: Metadata = {
  title: "Contact Us",
  description: "PennyVault - zero-code installment payments infrastructure for high-ticket merchants.",
};

export default function ContactPage() {
  return (
    <>
      {/* page hero */}
      <section className="pv-page-hero pv-page-hero-compact">
        <div className="container">
          <div className="row justify-content-center text-center">
            <div className="col-lg-8">
              <div className="subtitle wow fadeInUp">Contact Us</div>
              <h1 className="wow fadeInUp" data-wow-delay=".2s">
                Talk to the <span className="id-color">PennyVault</span> team
              </h1>
              <p className="lead mx-auto wow fadeInUp" data-wow-delay=".4s">
                Questions about a product, pricing or your account? Send us a message or chat with us now.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* contact */}
      <section className="pt-0">
        <div className="container">
          <div className="row g-5">
            {/* ways to reach us */}
            <div className="col-lg-5">
              <div className="pvh-contact-list">
                <a className="pvh-contact-item" href="#" data-chat-open>
                  <span className="pvh-product-icon">
                    <i className="fa-regular fa-comments"></i>
                  </span>
                  <div>
                    <b>Chat with us</b>
                    <span>Quick answers about products and pricing</span>
                  </div>
                  <i className="fa-regular fa-arrow-right"></i>
                </a>
                <a className="pvh-contact-item" href="mailto:hello@pennyvault.com">
                  <span className="pvh-product-icon">
                    <i className="fa-regular fa-envelope"></i>
                  </span>
                  <div>
                    <b>Email</b>
                    <span>hello@pennyvault.com</span>
                  </div>
                  <i className="fa-regular fa-arrow-right"></i>
                </a>
                {/* TODO: add the real WhatsApp business number */}
                <a className="pvh-contact-item" href="#">
                  <span className="pvh-product-icon">
                    <i className="fa-brands fa-whatsapp"></i>
                  </span>
                  <div>
                    <b>WhatsApp</b>
                    <span>Message us on WhatsApp</span>
                  </div>
                  <i className="fa-regular fa-arrow-right"></i>
                </a>
                <Link className="pvh-contact-item" href="/docs">
                  <span className="pvh-product-icon">
                    <i className="fa-regular fa-book"></i>
                  </span>
                  <div>
                    <b>Docs</b>
                    <span>Install guides for every product</span>
                  </div>
                  <i className="fa-regular fa-arrow-right"></i>
                </Link>
              </div>

              <div className="pvh-contact-note">
                <i className="fa-regular fa-credit-card"></i>
                <div>
                  <b>Paying in installments?</b> Questions about your own payment plan go to the business you bought from. You can also{" "}
                  <a href="#" className="id-color">
                    manage your plan here
                  </a>
                  .
                </div>
              </div>
            </div>

            {/* message form */}
            <div className="col-lg-7">
              <div className="pv-onb-card">
                {/* reads ?topic=..., so it renders behind a Suspense boundary */}
                <Suspense>
                  <ContactForm />
                </Suspense>
              </div>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
