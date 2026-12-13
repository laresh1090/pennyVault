"use client";

import { useState } from "react";

type Props = Omit<React.InputHTMLAttributes<HTMLInputElement>, "type">;

/** Password field with a show / hide eye button inside it. Works with .d-input and .form-control. */
export default function PasswordInput({ className = "", ...props }: Props) {
  const [show, setShow] = useState(false);
  return (
    <div className="pv-pass">
      <input {...props} type={show ? "text" : "password"} className={className} />
      <button
        type="button"
        className="pv-pass-toggle"
        aria-label={show ? "Hide password" : "Show password"}
        aria-pressed={show}
        title={show ? "Hide password" : "Show password"}
        onClick={() => setShow((s) => !s)}
      >
        <i className={`fa-regular ${show ? "fa-eye-slash" : "fa-eye"}`}></i>
      </button>
    </div>
  );
}

/** "Passwords match" / "Passwords don't match" under a confirm field. Shows nothing until something is typed. */
export function PasswordMatch({ password, confirm }: { password: string; confirm: string }) {
  if (!confirm) return null;
  const ok = password === confirm;
  return (
    <div className={`pv-match ${ok ? "ok" : "bad"}`} role="status" aria-live="polite">
      <i className={`fa-regular ${ok ? "fa-circle-check" : "fa-circle-xmark"}`}></i>
      {ok ? "Passwords match" : "Passwords don't match"}
    </div>
  );
}
