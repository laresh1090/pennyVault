"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api, ApiError, homeFor, type Me, type Session } from "@/lib/api";
import PasswordInput from "@/components/ui/password-input";
import { showFieldErrors, type FieldIssue } from "@/lib/alerts";
import FormAlert from "./form-alert";

export default function LoginForm() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [totp, setTotp] = useState("");
  const [needTotp, setNeedTotp] = useState(false);
  const [invalid, setInvalid] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Already signed in? Skip the form.
  useEffect(() => {
    api<Me>("/v1/auth/me")
      .then((me) => router.replace(homeFor(me.merchant)))
      .catch(() => {});
  }, [router]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const bad = {
      email: !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()),
      password: !password,
      totp: needTotp && !/^\d{6}$/.test(totp),
    };
    setInvalid(bad);
    const issues: FieldIssue[] = [];
    if (bad.email) issues.push({ field: "email", label: "Work email", message: email.trim() ? "That doesn't look like an email address." : "Enter the email you signed up with." });
    if (bad.password) issues.push({ field: "password", label: "Password", message: "Enter your password." });
    if (bad.totp) issues.push({ field: "totp", label: "Authenticator code", message: "Enter the 6-digit code from your authenticator app." });
    if (issues.length) return void showFieldErrors(issues);

    setBusy(true);
    setError(null);
    try {
      const res = await api<Session>("/v1/auth/login", {
        body: { email: email.trim(), password, ...(needTotp ? { totp } : {}) },
      });
      router.replace(homeFor(res.merchant));
    } catch (err) {
      const e = err as ApiError;
      if (e.code === "totp_required") {
        setNeedTotp(true);
        setError(null);
      } else {
        setError(e.message);
      }
      setBusy(false);
    }
  };

  return (
    <div className="pv-card pv-form-card wow fadeInUp">
      <h3 className="mb-4">Sign in to PennyVault</h3>
      <FormAlert message={error} />
      <form id="login_form" noValidate onSubmit={submit}>
        <div className="row g-4">
          <div className="col-md-12" data-field="email">
            <input
              type="email"
              name="email"
              autoComplete="email"
              className={`form-control${invalid.email ? " is-invalid" : ""}`}
              placeholder="Work Email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
          </div>
          <div className="col-md-12" data-field="password">
            <PasswordInput
              name="password"
              autoComplete="current-password"
              className={`form-control${invalid.password ? " is-invalid" : ""}`}
              placeholder="Password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </div>
          {needTotp && (
            <div className="col-md-12" data-field="totp">
              <input
                name="totp"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                autoFocus
                className={`form-control${invalid.totp ? " is-invalid" : ""}`}
                placeholder="6-digit code from your authenticator app"
                value={totp}
                onChange={(e) => setTotp(e.target.value.replace(/\D/g, ""))}
              />
            </div>
          )}
          <div className="col-md-12">
            <button type="submit" className="btn-main w-100" disabled={busy}>
              {busy ? "Signing in..." : "Sign In"}
            </button>
          </div>
        </div>
      </form>
      <p className="text-center mt-3 mb-0">
        <Link href="/forgot-password" className="id-color">
          Forgot your password?
        </Link>
      </p>
      <p className="text-center mt-2 mb-0">
        New to PennyVault?{" "}
        <Link href="/onboarding" className="id-color fw-bold">
          Create an account
        </Link>
      </p>
    </div>
  );
}
