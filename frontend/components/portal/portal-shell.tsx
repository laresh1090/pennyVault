"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ApiError } from "@/lib/api";
import { portalApi, setToken, useToken, usePortalCtx, type PortalCtx } from "./portal-session";

/*
 * The frame around every portal page (residem/account.html): the sign-in card when signed out,
 * else the top bar (My plans, Profile, Sign out) and the page. Inside a store's website
 * (?embed=1) the top bar gets a close button that tells the widget to close its overlay.
 */

interface PortalUi {
  ctx: PortalCtx;
  toast: (msg: string) => void;
}

const Ui = createContext<PortalUi | null>(null);

export function usePortalUi(): PortalUi {
  const ui = useContext(Ui);
  if (!ui) throw new Error("usePortalUi outside PortalShell");
  return ui;
}

/** Tell the widget (the store's page around us) to close the overlay. */
export function closeEmbed() {
  window.parent.postMessage({ type: "pv:close" }, "*");
}

function useBodyClasses(embed: boolean) {
  useEffect(() => {
    const b = document.body;
    b.classList.add("pv-dash");
    b.classList.remove("pv-site");
    // the widget shows its own close button until the page says it has one
    if (embed && window.parent !== window) window.parent.postMessage({ type: "pv:ready" }, "*");
    return () => {
      b.classList.remove("pv-dash");
      b.classList.add("pv-site");
    };
  }, [embed]);
}

export function PortalShell({ active, fromUrl, children }: { active: "plans" | "profile"; fromUrl?: boolean; children: React.ReactNode }) {
  const token = useToken();
  const ctx = usePortalCtx(fromUrl);
  useBodyClasses(ctx.embed);

  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setToastMsg(null), 3200);
  }, []);
  const [navOpen, setNavOpen] = useState(false);

  if (token === undefined) return null; // still on the server: the token is in the browser
  if (!token) return <SignIn ctx={ctx} />;

  const signOut = async () => {
    await portalApi("/auth/logout", { body: {} }).catch(() => undefined);
    setToken(null);
  };

  return (
    <Ui.Provider value={{ ctx, toast }}>
      <header className="c-top">
        <div className="c-top-inner">
          <Link href={`/account${ctx.suffix}`} className="pv-logo">
            Penny<span>Vault</span>
          </Link>
          <nav className={`c-nav${navOpen ? " open" : ""}`} onClick={() => setNavOpen(false)}>
            <Link href={`/account${ctx.suffix}`} className={active === "plans" ? "active" : undefined}>My plans</Link>
            <Link href={`/account/profile${ctx.suffix}`} className={active === "profile" ? "active" : undefined}>Profile</Link>
          </nav>
          <div className="ms-auto d-flex align-items-center gap-2">
            <button type="button" className="d-btn sm" onClick={() => void signOut()}>
              <i className="fa-regular fa-arrow-right-from-bracket"></i> Sign out
            </button>
            <button type="button" className="d-icon-btn d-md-none" aria-label="Menu" onClick={() => setNavOpen((o) => !o)}>
              <i className="fa-regular fa-bars"></i>
            </button>
            {ctx.embed && (
              <button type="button" className="d-icon-btn" aria-label="Close" onClick={closeEmbed}>
                <i className="fa-regular fa-xmark"></i>
              </button>
            )}
          </div>
        </div>
      </header>
      <main className="c-wrap">{children}</main>
      <div className={`d-toast${toastMsg ? " show" : ""}`} role="status">
        <i className="fa-regular fa-circle-check"></i> {toastMsg}
      </div>
    </Ui.Provider>
  );
}

// ==================================================================== sign in

interface CodeSent {
  sentTo: string;
  resendAfter: number;
  testCode?: string;
}

/** Frame of the signed-out pages: sign in, and the sign-in link page. */
export function SignInFrame({ embed, children }: { embed: boolean; children: React.ReactNode }) {
  useBodyClasses(embed);
  return (
    <div className="a-page">
      <div className="a-top">
        <span className="pv-logo">
          Penny<span>Vault</span>
        </span>
        {embed ? (
          <button type="button" className="d-icon-btn" aria-label="Close" onClick={closeEmbed}>
            <i className="fa-regular fa-xmark"></i>
          </button>
        ) : null}
      </div>
      <div className="a-center">
        <div className="a-card">
          <div className="a-card-body">{children}</div>
          <div className="a-secure">
            <i className="fa-regular fa-lock me-1"></i> No password needed &middot; Powered by PennyVault
          </div>
        </div>
      </div>
    </div>
  );
}

function SignIn({ ctx }: { ctx: PortalCtx }) {
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState<CodeSent | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [wait, setWait] = useState(0);

  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);

  const send = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) {
      setError("Enter the email address you used at checkout.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await portalApi<CodeSent>("/auth/code", { body: { email: email.trim() } });
      setSent(r);
      setCode("");
      setWait(r.resendAfter);
    } catch (err) {
      setError((err as ApiError).message);
    } finally {
      setBusy(false);
    }
  };

  const verify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^\d{6}$/.test(code.replace(/\s/g, ""))) {
      setError("Enter the 6-digit code from the email.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await portalApi<{ token: string }>("/auth/verify", { body: { email: email.trim(), code } });
      setToken(r.token);
    } catch (err) {
      setBusy(false);
      setError((err as ApiError).message);
    }
  };

  return (
    <SignInFrame embed={ctx.embed}>
      {!sent ? (
        <form onSubmit={(e) => void send(e)} noValidate>
          <h3 className="mb-1">Manage your payment plan</h3>
          <p className="fs-14 mb-4">Enter the email address you used at checkout. We&apos;ll send you a one-time code.</p>
          <div className="d-field">
            <label htmlFor="pv-s-email">Email</label>
            <input
              id="pv-s-email"
              className={`d-input${error ? " is-invalid" : ""}`}
              type="email"
              autoComplete="email"
              placeholder="you@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoFocus
            />
            {error && <div className="d-hint text-danger">{error}</div>}
          </div>
          <button type="submit" className="d-btn primary block" disabled={busy}>
            {busy ? <i className="fa-regular fa-spinner fa-spin"></i> : "Send code"}
          </button>
        </form>
      ) : (
        <form onSubmit={(e) => void verify(e)} noValidate>
          <h3 className="mb-1">Enter your code</h3>
          <p className="fs-14 mb-4">
            If <b className="text-dark">{sent.sentTo}</b> has a payment plan, a code is on its way. It works for 10 minutes.
            {sent.testCode && (
              <>
                {" "}
                <span className="d-badge amber">Test code: {sent.testCode}</span>
              </>
            )}
          </p>
          <div className="d-field">
            <label htmlFor="pv-s-code">6-digit code</label>
            <input
              id="pv-s-code"
              className={`d-input${error ? " is-invalid" : ""}`}
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={7}
              placeholder="------"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              autoFocus
            />
            {error && <div className="d-hint text-danger">{error}</div>}
          </div>
          <button type="submit" className="d-btn primary block" disabled={busy}>
            {busy ? <i className="fa-regular fa-spinner fa-spin"></i> : "Sign in"}
          </button>
          <div className="d-flex gap-2 mt-2">
            <button type="button" className="d-btn block" disabled={busy || wait > 0} onClick={() => void send()}>
              {wait > 0 ? `Send a new code (${wait}s)` : "Send a new code"}
            </button>
            <button
              type="button"
              className="d-btn block"
              onClick={() => {
                setSent(null);
                setError(null);
              }}
            >
              Use a different email
            </button>
          </div>
        </form>
      )}
    </SignInFrame>
  );
}
