"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { api, ApiError } from "@/lib/api";
import FormAlert from "./form-alert";

/** Opened from the link in the welcome email: confirms the address straight away. */
export default function VerifyEmail() {
  const token = useSearchParams().get("token") ?? "";
  const [state, setState] = useState<"working" | "ok" | "error">(token ? "working" : "error");
  const [error, setError] = useState(token ? "" : "This link is incomplete.");
  const sent = useRef(false); // links are single-use, so never send twice (React dev mode runs effects twice)

  useEffect(() => {
    if (!token || sent.current) return;
    sent.current = true;
    api("/v1/auth/verify-email", { body: { token } })
      .then(() => setState("ok"))
      .catch((e: ApiError) => {
        setError(e.message);
        setState("error");
      });
  }, [token]);

  return (
    <>
      <h3 className="mb-4">Email confirmation</h3>
      {state === "working" && (
        <p>
          <i className="fa-regular fa-spinner fa-spin id-color me-2"></i>Confirming your email...
        </p>
      )}
      {state === "ok" && <FormAlert ok message="Thanks, your email is confirmed." />}
      {state === "error" && <FormAlert message={`${error} Sign in and use "Resend email" on your dashboard to get a new link.`} />}
      {state !== "working" && (
        <Link href="/dashboard" className="btn-main w-100 text-center">Go to Dashboard</Link>
      )}
    </>
  );
}
