"use client";

import { useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { api, ApiError } from "@/lib/api";
import PasswordInput, { PasswordMatch } from "@/components/ui/password-input";
import { showFieldErrors, type FieldIssue } from "@/lib/alerts";
import FormAlert from "./form-alert";

export default function ResetPasswordForm() {
  const token = useSearchParams().get("token") ?? "";
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [invalid, setInvalid] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(token ? null : "This reset link is incomplete. Request a new one.");
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const bad = { password: password.length < 10, confirm: confirm !== password };
    setInvalid(bad);
    const issues: FieldIssue[] = [];
    if (bad.password) issues.push({ field: "password", label: "New password", message: "Use at least 10 characters." });
    if (bad.confirm) issues.push({ field: "confirm", label: "Confirm password", message: "Type the same password again. The two don't match yet." });
    if (issues.length) return void showFieldErrors(issues);
    setBusy(true);
    setError(null);
    try {
      await api("/v1/auth/reset-password", { body: { token, password } });
      setDone(true);
    } catch (err) {
      setError((err as ApiError).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <h3 className="mb-4">New password</h3>
      <FormAlert message={error} />
      {done ? (
        <>
          <FormAlert ok message="Your password has been changed." />
          <Link href="/login" className="btn-main w-100 text-center">Sign In</Link>
        </>
      ) : (
        <form noValidate onSubmit={submit}>
          <div className="row g-4">
            <div className="col-md-12" data-field="password">
              <PasswordInput name="password" autoComplete="new-password" className={`form-control${invalid.password ? " is-invalid" : ""}`} placeholder="New password (10+ characters)" value={password} onChange={(e) => setPassword(e.target.value)} required />
            </div>
            <div className="col-md-12" data-field="confirm">
              <PasswordInput
                name="confirm"
                autoComplete="new-password"
                className={`form-control${invalid.confirm || (confirm && confirm !== password) ? " is-invalid" : confirm ? " is-valid" : ""}`}
                placeholder="Confirm new password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                required
              />
              <PasswordMatch password={password} confirm={confirm} />
            </div>
            <div className="col-md-12">
              <button type="submit" className="btn-main w-100" disabled={busy || !token}>
                {busy ? "Saving..." : "Save Password"}
              </button>
            </div>
          </div>
        </form>
      )}
      {!done && (
        <p className="text-center mt-4 mb-0">
          Link expired? <Link href="/forgot-password" className="id-color fw-bold">Send a new one</Link>
        </p>
      )}
    </>
  );
}
