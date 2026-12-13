"use client";

import { useState } from "react";
import Link from "next/link";
import { api, ApiError } from "@/lib/api";
import FormAlert from "./form-alert";

export default function ForgotPasswordForm() {
  const [email, setEmail] = useState("");
  const [invalid, setInvalid] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const bad = !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
    setInvalid(bad);
    if (bad) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ message: string }>("/v1/auth/forgot-password", { body: { email: email.trim() } });
      setSent(res.message);
    } catch (err) {
      setError((err as ApiError).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <h3 className="mb-4">Reset your password</h3>
      <FormAlert message={error} />
      {sent ? (
        <FormAlert ok message={`${sent} Check your inbox (and spam folder). The link works for 1 hour.`} />
      ) : (
        <form noValidate onSubmit={submit}>
          <div className="row g-4">
            <div className="col-md-12">
              <input
                type="email"
                name="email"
                autoComplete="email"
                className={`form-control${invalid ? " is-invalid" : ""}`}
                placeholder="Work Email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </div>
            <div className="col-md-12">
              <button type="submit" className="btn-main w-100" disabled={busy}>
                {busy ? "Sending..." : "Send Reset Link"}
              </button>
            </div>
          </div>
        </form>
      )}
      <p className="text-center mt-4 mb-0">
        Remembered it? <Link href="/login" className="id-color fw-bold">Sign in</Link>
      </p>
    </>
  );
}
