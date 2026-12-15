"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { api, ApiError } from "@/lib/api";
import { showError, showFieldErrors, type FieldIssue } from "@/lib/alerts";

/** Staff sign-in: email, password and the code from the authenticator app, every time. */
export default function AdminLogin() {
  const router = useRouter();
  const [f, setF] = useState({ email: "", password: "", totp: "" });
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF((v) => ({ ...v, [k]: e.target.value }));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const issues = [
      !f.email.trim() && { field: "a-email", label: "Email", message: "Enter your email" },
      !f.password && { field: "a-password", label: "Password", message: "Enter your password" },
      !/^\d{6}$/.test(f.totp.trim()) && { field: "a-totp", label: "Authenticator code", message: "Enter the 6-digit code from your authenticator app" },
    ].filter((x): x is FieldIssue => Boolean(x));
    if (issues.length) return void showFieldErrors(issues);
    setBusy(true);
    try {
      await api("/v1/admin/auth/login", { body: { email: f.email.trim(), password: f.password, totp: f.totp.trim() } });
      router.replace("/admin");
    } catch (err) {
      setF((v) => ({ ...v, totp: "" }));
      void showError((err as ApiError).message, "Couldn't sign in");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="d-loading">
      <form className="d-card d-card-body" style={{ width: "100%", maxWidth: 400 }} noValidate onSubmit={submit}>
        <span className="pv-logo d-block mb-1">Penny<span>Vault</span></span>
        <p className="fs-14 mb-4">Staff console. Every action is recorded.</p>
        <div className="d-field" data-field="a-email">
          <label htmlFor="a-email">Email</label>
          <input id="a-email" className="d-input" type="email" autoComplete="username" value={f.email} onChange={set("email")} />
        </div>
        <div className="d-field" data-field="a-password">
          <label htmlFor="a-password">Password</label>
          <input id="a-password" className="d-input" type="password" autoComplete="current-password" value={f.password} onChange={set("password")} />
        </div>
        <div className="d-field" data-field="a-totp">
          <label htmlFor="a-totp">Authenticator code</label>
          <input id="a-totp" className="d-input" inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="123456" value={f.totp} onChange={set("totp")} />
        </div>
        <button type="submit" className="d-btn primary w-100" disabled={busy}>{busy ? "Signing in..." : "Sign in"}</button>
      </form>
    </div>
  );
}
