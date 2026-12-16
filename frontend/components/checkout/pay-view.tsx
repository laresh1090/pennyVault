"use client";

import { useCallback, useEffect, useState } from "react";
import { useParams, useSearchParams } from "next/navigation";
import { api, ApiError, type Minor } from "@/lib/api";
import { moneyExact } from "@/lib/money";

/*
 * The pay link page (/pay/<token>), opened from the "Pay" button in reminder, overdue and
 * failed-payment emails. It shows what is due on the plan and sends the buyer to Paystack to pay
 * it with any card. Paystack sends them back here with ?reference=..., and we ask the API how it
 * went (the API confirms with Paystack itself).
 */

type InstallmentStatus = "UPCOMING" | "DUE" | "FAILED" | "OVERDUE";

interface PayInfo {
  mode: "TEST" | "LIVE";
  store: { name: string; logoUrl: string | null; contact: string };
  customer: { firstName: string };
  item: string;
  currency: string;
  tenure: number;
  status: "ACTIVE" | "OVERDUE" | "DEFAULTED" | "COMPLETED" | "PAID_OFF" | "CANCELLED" | "WRITTEN_OFF";
  paidCount: number;
  remainingKobo: Minor;
  next: { sequence: number; dueDate: string; status: InstallmentStatus; amountKobo: Minor; lateFeeKobo: Minor } | null;
}

interface PayResult {
  reference: string;
  status: "PENDING" | "SUCCESS" | "FAILED" | "REVIEW" | "REFUNDED" | "PARTIALLY_REFUNDED";
  message: string | null;
}

const dateText = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

const DUE_TEXT: Record<InstallmentStatus, string> = {
  UPCOMING: "due",
  DUE: "due today",
  FAILED: "due",
  OVERDUE: "was due",
};

export default function PayView() {
  const { token } = useParams<{ token: string }>();
  const search = useSearchParams();
  const [info, setInfo] = useState<PayInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<PayResult | null>(null);
  const returned = search.get("reference") ?? search.get("trxref");
  const cancelled = search.get("payment") === "cancelled";

  const load = useCallback(async () => {
    try {
      setInfo(await api<PayInfo>(`/v1/pay/${encodeURIComponent(token)}`));
    } catch (e) {
      setError((e as ApiError).message);
    }
  }, [token]);

  useEffect(() => {
    void (async () => {
      await load();
    })();
  }, [load]);

  // Back from Paystack: ask until the payment is settled (a few seconds at most).
  useEffect(() => {
    if (!returned) return;
    let stop = false;
    let tries = 0;
    const tick = async () => {
      try {
        const r = await api<PayResult>(`/v1/pay/${encodeURIComponent(token)}/status?reference=${encodeURIComponent(returned)}`);
        if (stop) return;
        if (r.status !== "PENDING" || ++tries > 20) {
          setResult(r);
          void load();
          return;
        }
      } catch (e) {
        if (!stop) setError((e as ApiError).message);
        return;
      }
      setTimeout(() => void tick(), 2000);
    };
    void tick();
    return () => {
      stop = true;
    };
  }, [returned, token, load]);

  const pay = async () => {
    setBusy(true);
    try {
      const r = await api<{ authorizationUrl: string }>(`/v1/pay/${encodeURIComponent(token)}`, { body: {} });
      window.location.href = r.authorizationUrl;
    } catch (e) {
      setBusy(false);
      setError((e as ApiError).message);
    }
  };

  const money = (k: Minor) => moneyExact(k, info?.currency ?? "NGN");

  let body: React.ReactNode;
  let footer: React.ReactNode = null;
  if (error && !info) {
    body = <Notice icon="fa-link-slash" title="This link doesn't work" text={error} />;
  } else if (!info || (returned && !result)) {
    body = (
      <div className="pv-co-state">
        <i className="fa-regular fa-spinner fa-spin"></i>
        <p>{returned ? "Confirming your payment..." : "Loading..."}</p>
      </div>
    );
  } else if (result?.status === "SUCCESS") {
    body = (
      <Notice
        icon="fa-circle-check"
        tone="ok"
        title="Payment received"
        text={`Thank you, ${info.customer.firstName}. ${info.store.name} has your payment. A receipt is on its way to your email.${info.next ? ` Next: ${money(info.next.amountKobo)} ${DUE_TEXT[info.next.status]} ${dateText(info.next.dueDate)}.` : " That was your last payment."}`}
      />
    );
  } else if (result?.status === "REVIEW") {
    body = <Notice icon="fa-circle-info" title="We're checking this payment" text={`Your payment came in, but it needs a quick check (it may have been paid already). ${info.store.name} will contact you, or write to ${info.store.contact}.`} />;
  } else if (!info.next) {
    const done = info.status === "COMPLETED" || info.status === "PAID_OFF";
    body = (
      <Notice
        icon={done ? "fa-circle-check" : "fa-circle-info"}
        tone={done ? "ok" : undefined}
        title={done ? "Nothing left to pay" : "This plan is closed"}
        text={done ? `Your plan for ${info.item} is fully paid. Thank you!` : `This plan was ${info.status === "WRITTEN_OFF" ? "closed by the store" : "cancelled"}. Questions? Contact ${info.store.name} at ${info.store.contact}.`}
      />
    );
  } else {
    const n = info.next;
    const late = n.status === "OVERDUE" || n.status === "FAILED";
    body = (
      <>
        <p className="pv-pay-hi">Hi {info.customer.firstName},</p>
        <div className="pv-pay-due">
          <span>Payment {n.sequence} of {info.tenure} · {info.item}</span>
          <b>{money(n.amountKobo)}</b>
          <small className={late ? "late" : undefined}>
            {late ? "Was due" : n.status === "DUE" ? "Due today," : "Due"} {dateText(n.dueDate)}
            {BigInt(n.lateFeeKobo) > BigInt(0) && ` · includes a ${money(n.lateFeeKobo)} late fee`}
          </small>
        </div>
        <div className="pv-pay-kv">
          <div><small>Paid so far</small><b>{info.paidCount} of {info.tenure} payments</b></div>
          <div><small>Left on the plan</small><b>{money(info.remainingKobo)}</b></div>
        </div>
        {result?.status === "FAILED" && <p className="pv-co-notice">{result.message}</p>}
        {cancelled && !result && <p className="pv-co-notice">You left the payment page. Nothing was charged.</p>}
        {error && <p className="pv-co-notice">{error}</p>}
        <p className="pv-pay-note">You pay on Paystack&apos;s secure page with any card. Questions? Contact {info.store.name} at {info.store.contact}.</p>
      </>
    );
    footer = (
      <button type="button" className="btn-main pv-co-next-btn" disabled={busy} onClick={() => void pay()}>
        {busy ? <i className="fa-regular fa-spinner fa-spin"></i> : `Pay ${money(n.amountKobo)}`}
      </button>
    );
  }

  return (
    <div className="pv-co-wrap">
      <div className="pv-co-card">
        <div className="pv-co-head">
          <img src={info?.store.logoUrl ?? "/images/pv-icon.svg"} alt="" width={28} height={28} />
          <div className="pv-co-head-text">
            <b>
              {info?.store.name ?? "PennyVault"}
              {info?.mode === "TEST" && <em className="pv-co-test">TEST</em>}
            </b>
            <span>Installment payment</span>
          </div>
        </div>
        <div className="pv-co-body">{body}</div>
        <div className="pv-co-foot">
          {footer && <div className="pv-co-actions">{footer}</div>}
          <p>
            <i className="fa-regular fa-lock"></i> Secured by PennyVault · payments by Paystack
          </p>
        </div>
      </div>
    </div>
  );
}

function Notice({ icon, title, text, tone }: { icon: string; title: string; text: string; tone?: "ok" }) {
  return (
    <div className={`pv-co-state pv-pay-notice${tone ? ` ${tone}` : ""}`}>
      <i className={`fa-regular ${icon}`}></i>
      <b>{title}</b>
      <p>{text}</p>
    </div>
  );
}
