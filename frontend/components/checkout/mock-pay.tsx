"use client";

import { useEffect, useState } from "react";
import { useParams, useSearchParams } from "next/navigation";
import { moneyExact } from "@/lib/money";

/*
 * A pretend Paystack page for development (the API only links here when PAYSTACK_MOCK=true).
 * "Pay" returns to the checkout the way Paystack does, with ?reference=...;
 * "Cancel" goes to the cancel address. Both must be on this site, so it can't be used to
 * send anyone elsewhere.
 */
export default function MockPay() {
  const { ref } = useParams<{ ref: string }>();
  const q = useSearchParams();
  const [framed, setFramed] = useState(false);

  useEffect(() => {
    const inFrame = window.self !== window.top;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- known only in the browser
    setFramed(inFrame);
    if (inFrame) document.documentElement.classList.add("pv-in-frame");
  }, []);

  const sameSite = (raw: string | null): URL | null => {
    if (!raw || typeof window === "undefined") return null;
    try {
      const u = new URL(raw, window.location.origin);
      return u.origin === window.location.origin ? u : null;
    } catch {
      return null;
    }
  };

  const go = (outcome: "paid" | "cancelled") => {
    if (outcome === "paid") {
      const back = sameSite(q.get("back"));
      if (!back) return;
      back.searchParams.set("trxref", ref);
      back.searchParams.set("reference", ref);
      window.location.href = back.toString();
    } else {
      const cancel = sameSite(q.get("cancel"));
      if (cancel) window.location.href = cancel.toString();
    }
  };

  const amount = q.get("amount") ?? "0";
  const currency = q.get("currency") ?? "NGN";

  return (
    <div className="pv-co-wrap">
      <div className="pv-co-card pv-mockpay" data-framed={framed || undefined}>
        <div className="pv-co-head">
          <span className="pv-mockpay-logo">
            <i className="fa-regular fa-credit-card"></i>
          </span>
          <div className="pv-co-head-text">
            <b>
              Test payment<em className="pv-co-test">MOCK</em>
            </b>
            <span>No real money moves</span>
          </div>
        </div>
        <div className="pv-co-body">
          <p className="pv-mockpay-email">{q.get("email")}</p>
          <p className="pv-mockpay-amount">{moneyExact(amount, currency)}</p>
          <p className="pv-mockpay-ref">Reference {ref}</p>
          <div className="pv-mockpay-card">
            <span>Card</span>
            <b>4084 0840 8408 4081</b>
            <small>Paystack&apos;s test card. In real mode this page is Paystack&apos;s own.</small>
          </div>
        </div>
        <div className="pv-co-foot">
          <div className="pv-co-actions">
            <button type="button" className="pv-co-back pv-mockpay-cancel" onClick={() => go("cancelled")}>
              Cancel
            </button>
            <button type="button" className="btn-main pv-co-next-btn" onClick={() => go("paid")}>
              Pay {moneyExact(amount, currency)}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
