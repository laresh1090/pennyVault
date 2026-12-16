"use client";

import { createContext, useCallback, useContext, useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { api, ApiError } from "@/lib/api";
import { showError } from "@/lib/alerts";

/*
 * PennyVault staff console (residem/admin.html): sidebar, top bar, and the signed-in admin shared
 * with every page. Not signed in -> /admin/login. Every change made here is in the audit log.
 */

export type AdminPermission = "read" | "review" | "fee" | "payments" | "flags" | "staff" | "users" | "ops";

export interface Admin {
  id: string;
  email: string;
  name: string;
  role: "SUPER_ADMIN" | "OPS" | "FINANCE" | "SUPPORT";
  permissions: AdminPermission[];
}

interface AdminCtx {
  admin: Admin;
  can: (p: AdminPermission) => boolean;
  toast: (msg: string) => void;
}

const AdminContext = createContext<AdminCtx | null>(null);

export function useAdmin(): AdminCtx {
  const ctx = useContext(AdminContext);
  if (!ctx) throw new Error("useAdmin must be used inside the admin shell");
  return ctx;
}

const ROLE_NAME: Record<Admin["role"], string> = { SUPER_ADMIN: "Super admin", OPS: "Operations", FINANCE: "Finance", SUPPORT: "Support" };

function NavLink({ href, icon, children, active }: { href: string; icon: string; children: React.ReactNode; active: boolean }) {
  return (
    <Link href={href} className={active ? "active" : undefined} aria-current={active ? "page" : undefined}>
      <i className={`fa-regular ${icon}`}></i>
      {children}
    </Link>
  );
}

export default function AdminShell({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  // sign-in and the setup link for new staff work without a session
  const isLogin = pathname === "/admin/login" || pathname === "/admin/setup";
  const [admin, setAdmin] = useState<Admin | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(0);
  const [toastMsg, setToastMsg] = useState<{ text: string; id: number } | null>(null);

  useEffect(() => {
    const b = document.body;
    b.classList.add("pv-dash", "pv-admin");
    b.classList.remove("pv-site");
    return () => {
      b.classList.remove("pv-dash", "pv-admin", "nav-open");
      b.classList.add("pv-site");
    };
  }, []);

  useEffect(() => {
    if (isLogin) return;
    api<{ admin: Admin }>("/v1/admin/auth/me")
      .then((r) => setAdmin(r.admin))
      .catch((e: ApiError) => {
        if (e.status === 401) router.replace("/admin/login");
        else setFailed(e.message);
      });
  }, [isLogin, router]);

  // the review queue count in the sidebar, on each page change
  useEffect(() => {
    if (!admin) return;
    api<{ merchants: { waitingForReview: number } }>("/v1/admin/overview")
      .then((o) => setWaiting(o.merchants.waitingForReview))
      .catch(() => {});
  }, [admin, pathname]);

  useEffect(() => {
    document.body.classList.remove("nav-open");
  }, [pathname]);

  const toast = useCallback((text: string) => setToastMsg({ text, id: Date.now() }), []);
  useEffect(() => {
    if (!toastMsg) return;
    const t = window.setTimeout(() => setToastMsg(null), 2600);
    return () => window.clearTimeout(t);
  }, [toastMsg]);

  if (isLogin) return <>{children}</>;

  if (!admin) {
    return (
      <div className="d-loading">
        {failed ? (
          <div className="d-card d-card-body text-center" style={{ maxWidth: 420 }}>
            <h4>We couldn&apos;t load the console</h4>
            <p className="fs-14">{failed}</p>
            <button type="button" className="d-btn primary" onClick={() => window.location.reload()}>Try again</button>
          </div>
        ) : (
          <i className="fa-regular fa-spinner fa-spin id-color"></i>
        )}
      </div>
    );
  }

  const is = (href: string) => (href === "/admin" ? pathname === "/admin" : pathname.startsWith(href));
  const logout = async () => {
    try {
      await api("/v1/admin/auth/logout", { body: {} });
    } catch (e) {
      void showError((e as ApiError).message);
    }
    router.replace("/admin/login");
  };

  return (
    <AdminContext.Provider value={{ admin, can: (p) => admin.permissions.includes(p), toast }}>
      <div className="d-shell">
        <aside className="d-side">
          <div className="d-brand">
            <Link href="/admin" className="pv-logo">Penny<span>Vault</span></Link>
            <small>Staff</small>
          </div>
          <nav className="d-nav" aria-label="Admin">
            <NavLink href="/admin" icon="fa-gauge-high" active={is("/admin")}>Overview</NavLink>
            <NavLink href="/admin/merchants" icon="fa-store" active={is("/admin/merchants")}>
              Merchants {waiting > 0 && <span className="d-count">{waiting}</span>}
            </NavLink>
            <NavLink href="/admin/users" icon="fa-users" active={is("/admin/users")}>Users</NavLink>
            <div className="d-label">Money</div>
            <NavLink href="/admin/payments" icon="fa-scale-balanced" active={is("/admin/payments")}>Payments</NavLink>
            <NavLink href="/admin/settlements" icon="fa-money-bill-transfer" active={is("/admin/settlements")}>Settlements</NavLink>
            <NavLink href="/admin/reconciliation" icon="fa-list-check" active={is("/admin/reconciliation")}>Reconciliation</NavLink>
            <div className="d-label">Platform</div>
            <NavLink href="/admin/health" icon="fa-heart-pulse" active={is("/admin/health")}>System health</NavLink>
            <NavLink href="/admin/webhooks" icon="fa-paper-plane" active={is("/admin/webhooks")}>Webhooks</NavLink>
            <NavLink href="/admin/settings" icon="fa-sliders" active={is("/admin/settings")}>Settings</NavLink>
            <NavLink href="/admin/flags" icon="fa-flag" active={is("/admin/flags")}>Feature flags</NavLink>
            <NavLink href="/admin/team" icon="fa-user-shield" active={is("/admin/team")}>Admin team</NavLink>
            <NavLink href="/admin/audit" icon="fa-clipboard-list" active={is("/admin/audit")}>Audit log</NavLink>
          </nav>
          <div className="d-side-foot">
            <div className="d-help"><b>Restricted area</b>Every change here is recorded in the audit log.</div>
          </div>
        </aside>
        <div className="d-nav-scrim" onClick={() => document.body.classList.remove("nav-open")} aria-hidden="true"></div>

        <div className="d-main">
          <div className="d-top" role="banner">
            <button type="button" className="d-icon-btn d-burger" aria-label="Menu" onClick={() => document.body.classList.toggle("nav-open")}>
              <i className="fa-regular fa-bars"></i>
            </button>
            <div className="d-grow"></div>
            <span className="fs-13 me-2">{admin.name} · {ROLE_NAME[admin.role]}</span>
            <button type="button" className="d-btn sm" onClick={() => void logout()}>Sign out</button>
          </div>
          <main className="d-body">{children}</main>
        </div>
      </div>
      <div className={`d-toast${toastMsg ? " show" : ""}`} role="status" aria-live="polite">
        {toastMsg && (
          <>
            <i className="fa-regular fa-circle-check"></i>
            {toastMsg.text}
          </>
        )}
      </div>
    </AdminContext.Provider>
  );
}
