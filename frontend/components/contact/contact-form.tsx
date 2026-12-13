"use client";

import { useState, type FormEvent } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";

const TOPICS = [
  { value: "Installments", icon: "fa-calendar-check", label: "Installments" },
  { value: "Affiliates", icon: "fa-user-group", label: "Affiliates" },
  { value: "Harjota", icon: "fa-chart-line", label: "Harjota" },
  { value: "Something else", icon: "fa-circle-question", label: "Other" },
];

type Field = "name" | "email" | "message" | "topic";

/** Contact page form: topic picker, required-field validation and sent state. */
export default function ContactForm() {
  const searchParams = useSearchParams();
  // Preselect the topic from ?topic=harjota
  const [topic, setTopic] = useState(() => {
    const want = (searchParams.get("topic") ?? "").toLowerCase();
    return TOPICS.find((t) => want && t.value.toLowerCase() === want)?.value ?? "";
  });
  const [invalid, setInvalid] = useState<Partial<Record<Field, boolean>>>({});
  const [done, setDone] = useState<{ name: string; email: string } | null>(null);

  const cls = (base: string, field: Field) => (invalid[field] ? `${base} is-invalid` : base);

  const pickTopic = (value: string) => {
    setTopic(value);
    setInvalid((s) => ({ ...s, topic: false }));
  };

  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const get = (k: string) => String(data.get(k) ?? "").trim();
    const name = get("name");
    const email = get("email");
    const bad: Partial<Record<Field, boolean>> = {
      name: !name,
      email: !email || email.indexOf("@") < 1,
      topic: !topic,
      message: !get("message"),
    };
    setInvalid(bad);
    if (Object.values(bad).some(Boolean)) return;
    // Backend hook: POST /contact with the form fields (name, email, business, phone, topic, message)
    setDone({ name: name.split(" ")[0], email });
  };

  return (
    <form id="contact_form" noValidate data-contact-form onSubmit={onSubmit}>
      <div data-contact-fields hidden={!!done}>
        <h3>Send us a message</h3>
        <p className="mb-4">We usually reply within one working day.</p>
        <div className="row g-3">
          <div className="col-md-6 d-field"><label htmlFor="c-name">Your name</label><input id="c-name" name="name" className={cls("d-input", "name")} placeholder="Full name" required /></div>
          <div className="col-md-6 d-field"><label htmlFor="c-email">Work email</label><input id="c-email" name="email" type="email" className={cls("d-input", "email")} placeholder="you@business.com" required /></div>
          <div className="col-md-6 d-field"><label htmlFor="c-business">Business name</label><input id="c-business" name="business" className="d-input" placeholder="e.g. Adeola Motors" /></div>
          <div className="col-md-6 d-field"><label htmlFor="c-phone">Phone (optional)</label><input id="c-phone" name="phone" className="d-input" placeholder="+234 800 000 0000" inputMode="tel" /></div>
          <div className="col-12 d-field"><label>What is it about?</label>
            <div className={cls("pv-choices pvh-topic", "topic")} data-choices="topic">
              {TOPICS.map((t) => (
                <button key={t.value} type="button" data-v={t.value} className={topic === t.value ? "active" : undefined} onClick={() => pickTopic(t.value)}>
                  <i className={`fa-regular ${t.icon}`}></i>{t.label}
                </button>
              ))}
            </div>
            <input type="hidden" name="topic" value={topic} required />
          </div>
          <div className="col-12 d-field"><label htmlFor="c-message">Message</label><textarea id="c-message" name="message" className={cls("d-input", "message")} rows={5} placeholder="How can we help?" required></textarea></div>
        </div>
        <div className="pv-onb-nav" style={{ display: "flex" }}>
          <span className="fs-14">We&apos;ll only use your details to reply.</span>
          <button type="submit" className="btn-main">Send Message</button>
        </div>
      </div>
      {/* Backend hook: POST /contact */}
      <div className="text-center py-4" data-contact-done hidden={!done}>
        <div className="pv-onb-done"><i className="fa-regular fa-check"></i></div>
        <h3 className="mb-1">Message sent</h3>
        <p className="mb-4">Thanks <span data-contact-name>{done?.name}</span>. We&apos;ll reply to <b data-contact-email>{done?.email}</b> within one working day.</p>
        <Link className="pv-textlink" href="/">Back to home <i className="fa-regular fa-arrow-right"></i></Link>
      </div>
    </form>
  );
}
