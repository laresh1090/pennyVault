"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { api, ApiError, dashboardMode, setDashboardMode, type DashboardMode, type Me, type Merchant, type ProductKey } from "@/lib/api";
import { money as fmtMoney } from "@/lib/money";
import { confirmAction, showError, showInfo } from "@/lib/alerts";
import { DashboardContext, PRODUCT_KEYS, PRODUCT_META, type Badges, type OverviewTab } from "./dashboard-context";

/*
 * The merchant dashboard frame from residem/app.html: sidebar, top bar, sandbox banner, toast.
 * It loads the signed-in merchant once and shares it with every dashboard page.
 *   not signed in        -> /login
 *   setup not finished   -> /onboarding (the wizard resumes at the first unfinished step)
 */

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join("");

function NavLink({ href, icon, children, active, off }: { href: string; icon: string; children: React.ReactNode; active: boolean; off?: boolean }) {
  return (
    <Link href={href} className={active ? "active" : undefined} aria-current={active ? "page" : undefined}>
      <i className={`fa-regular ${icon}`}></i>
      {children}
      {off && <span className="d-off">Off</span>}
    </Link>
  );
}

export default function DashboardShell({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [me, setMe] = useState<Me | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [menu, setMenu] = useState(false);
  const [search, setSearch] = useState(false);
  const [overviewTab, setOverviewTab] = useState<OverviewTab>("overview");
  const [toastMsg, setToastMsg] = useState<{ text: string; id: number } | null>(null);
  const [badges, setBadges] = useState<Badges>({ activePlans: 0, needsReview: 0 });
  const [searchText, setSearchText] = useState("");
  const menuRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLDivElement>(null);

  // ---------------------------------------------------------------- session
  const loadMe = useCallback(
    () =>
      api<Me>("/v1/auth/me")
        .then((m) => {
          if (!m.merchant.onboarding.complete) router.replace("/onboarding");
          else setMe(m);
        })
        .catch((e: ApiError) => {
          if (e.status === 401) router.replace("/login");
          // live was picked in this browser but isn't allowed (any more): back to test
          else if (e.status === 403 && dashboardMode() === "live") {
            setDashboardMode("test");
            window.location.reload();
          } else setFailed(e.message);
        }),
    [router],
  );
  useEffect(() => {
    void loadMe();
  }, [loadMe]);

  // The dashboard styles hang off <body> classes (pv-dash, mode-sandbox, nav-open)
  useEffect(() => {
    const b = document.body;
    b.classList.add("pv-dash");
    b.classList.remove("pv-site");
    return () => {
      b.classList.remove("pv-dash", "mode-sandbox", "nav-open");
      b.classList.add("pv-site");
    };
  }, []);
  useEffect(() => {
    document.body.classList.toggle("mode-sandbox", me?.mode !== "live");
  }, [me?.mode]);

  // Close the mobile nav and the account menu after navigating
  useEffect(() => {
    document.body.classList.remove("nav-open");
  }, [pathname]);

  // Close the account menu and the search box on outside click / Esc
  useEffect(() => {
    if (!menu && !search) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!menuRef.current?.contains(t)) setMenu(false);
      if (!searchRef.current?.contains(t)) setSearch(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setMenu(false);
      setSearch(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [menu, search]);

  // ---------------------------------------------------------------- shared actions
  const toast = useCallback((text: string) => setToastMsg({ text, id: Date.now() }), []);
  // each new toast restarts the timer
  useEffect(() => {
    if (!toastMsg) return;
    const timer = window.setTimeout(() => setToastMsg(null), 2600);
    return () => window.clearTimeout(timer);
  }, [toastMsg]);

  // sidebar numbers: on load, on every page change, and when a page asks
  const installmentsOn = Boolean(me?.merchant.enabledProducts.includes("installments"));
  const refreshBadges = useCallback(() => {
    if (!installmentsOn) return;
    api<Badges>("/v1/merchant/badges").then(setBadges).catch(() => {});
  }, [installmentsOn]);
  useEffect(() => {
    refreshBadges();
  }, [refreshBadges, pathname]);

  const setMerchant = useCallback((m: Merchant) => setMe((prev) => (prev ? { ...prev, merchant: m } : prev)), []);

  const enableProduct = useCallback(
    async (key: ProductKey) => {
      const p = PRODUCT_META[key];
      const ok = await confirmAction(`Turn on ${p.name}?`, `${p.blurb} We'll take you through a short setup for ${p.name} now.`, `Turn on ${p.name}`);
      if (!ok) return;
      try {
        await api(`/v1/merchant/products/${key}/enable`, { body: {} });
        router.push("/onboarding");
      } catch (e) {
        void showError((e as ApiError).message);
      }
    },
    [router],
  );

  const logout = async () => {
    await api("/v1/auth/logout", { body: {} }).catch(() => {});
    router.replace("/login");
  };

  /** Show test or live data. Everything reloads, so no page keeps the other mode's numbers. */
  const switchMode = (mode: DashboardMode) => {
    if (mode === me?.mode) return;
    setDashboardMode(mode);
    window.location.reload();
  };

  const goLive = () => {
    if (me?.merchant.liveEnabled) return switchMode("live");
    if (me?.merchant.status === "PENDING_REVIEW") {
      return void showInfo("Your business is with the PennyVault team for review. We'll email you when live mode is on, usually within two working days.", "Review in progress");
    }
    void showInfo(
      "Finish the Get started list on your overview and submit your business for review. Once PennyVault approves it, you can switch to live here.",
      "Live mode isn't on yet",
    );
  };

  const reloadMe = useCallback(async () => {
    await loadMe();
  }, [loadMe]);

  const ctx = useMemo(
    () =>
      me
        ? { me, setMerchant, reloadMe, toast, enableProduct, money: (minor: number | string) => fmtMoney(minor, me.merchant.currency), overviewTab, setOverviewTab, badges, refreshBadges }
        : null,
    [me, setMerchant, reloadMe, toast, enableProduct, overviewTab, badges, refreshBadges],
  );

  // ---------------------------------------------------------------- render
  if (!me || !ctx) {
    return (
      <div className="d-loading">
        {failed ? (
          <div className="d-card d-card-body text-center" style={{ maxWidth: 420 }}>
            <div className="d-empty-icon mb-3"><i className="fa-regular fa-plug-circle-exclamation"></i></div>
            <h4>We couldn&apos;t load your dashboard</h4>
            <p className="fs-14">{failed}</p>
            <button type="button" className="d-btn primary" onClick={() => window.location.reload()}>Try again</button>
          </div>
        ) : (
          <div className="text-center">
            <span className="pv-logo d-block mb-3">Penny<span>Vault</span></span>
            <i className="fa-regular fa-spinner fa-spin id-color"></i>
          </div>
        )}
      </div>
    );
  }

  const { merchant, user } = me;
  const on = (k: ProductKey) => merchant.enabledProducts.includes(k);
  const is = (href: string) => (href === "/dashboard" ? pathname === "/dashboard" : pathname.startsWith(href));
  const live = me.mode === "live";

  return (
    <DashboardContext.Provider value={ctx}>
      <div className="d-shell">
        {/* ============ SIDEBAR ============ */}
        <aside className="d-side">
          <div className="d-brand">
            <Link href="/" className="pv-logo">Penny<span>Vault</span></Link>
          </div>
          <nav className="d-nav" aria-label="Dashboard">
            <NavLink href="/dashboard" icon="fa-house" active={is("/dashboard")}>Overview</NavLink>
            <div className="d-label">Installments</div>
            <NavLink href="/dashboard/installments" icon="fa-calendar-check" active={is("/dashboard/installments")} off={!on("installments")}>
              Payment plans {on("installments") && <span className="d-count">{badges.activePlans}</span>}
            </NavLink>
            <NavLink href="/dashboard/customers" icon="fa-users" active={is("/dashboard/customers")} off={!on("installments")}>Customers</NavLink>
            <NavLink href="/dashboard/products" icon="fa-box" active={is("/dashboard/products")} off={!on("installments")}>Products</NavLink>
            <div className="d-label">Affiliates</div>
            <NavLink href="/dashboard/affiliates" icon="fa-user-group" active={is("/dashboard/affiliates")} off={!on("affiliates")}>Affiliate program</NavLink>
            <div className="d-label">Harjota</div>
            <NavLink href="/dashboard/harjota" icon="fa-chart-line" active={is("/dashboard/harjota")} off={!on("harjota")}>Weekly report</NavLink>
            <div className="d-label">Money</div>
            <NavLink href="/dashboard/payouts" icon="fa-building-columns" active={is("/dashboard/payouts")}>Payouts</NavLink>
            <div className="d-label">Account</div>
            <NavLink href="/dashboard/settings" icon="fa-gear" active={is("/dashboard/settings")}>Settings</NavLink>
            <NavLink href="/dashboard/team" icon="fa-user-shield" active={is("/dashboard/team")}>Team</NavLink>
            <div className="d-label">Developers</div>
            <NavLink href="/dashboard/sandbox" icon="fa-flask" active={is("/dashboard/sandbox")}>Sandbox Testing</NavLink>
            <Link href="/docs"><i className="fa-regular fa-book"></i>Docs</Link>
          </nav>
          <div className="d-side-foot">
            <div className="d-help">
              <b>Need help?</b>Email <a className="d-link" href="mailto:hello@pennyvault.com">hello@pennyvault.com</a>
            </div>
          </div>
        </aside>
        <div className="d-nav-scrim" onClick={() => document.body.classList.remove("nav-open")} aria-hidden="true"></div>

        <div className="d-main">
          {/* ============ TOP BAR ============ */}
          {/* a div, not <header>: the public site's template script restyles every <header> it finds */}
          <div className="d-top" role="banner">
            <button type="button" className="d-icon-btn d-burger" aria-label="Menu" onClick={() => document.body.classList.toggle("nav-open")}>
              <i className="fa-regular fa-bars"></i>
            </button>
            {pathname === "/dashboard" && (
              <div className="d-top-tabs" role="tablist" aria-label="Dashboard sections">
                {(["overview", ...PRODUCT_KEYS.filter(on)] as OverviewTab[]).map((t) => (
                  <button
                    type="button"
                    role="tab"
                    key={t}
                    aria-selected={overviewTab === t}
                    className={overviewTab === t ? "active" : undefined}
                    onClick={() => setOverviewTab(t)}
                  >
                    <i className={`fa-regular ${t === "overview" ? "fa-grid-2" : PRODUCT_META[t].icon}`}></i>
                    <span>{t === "overview" ? "Overview" : PRODUCT_META[t].name}</span>
                  </button>
                ))}
              </div>
            )}
            <div className="d-grow"></div>
            {merchant.liveEnabled ? (
              <div className="d-pills d-mode-switch" role="group" aria-label="Test or live data">
                <button type="button" className={!live ? "active" : undefined} aria-pressed={!live} onClick={() => switchMode("test")}>Test</button>
                <button type="button" className={live ? "active live" : undefined} aria-pressed={live} onClick={() => switchMode("live")}>Live</button>
              </div>
            ) : (
              live && <span className="d-badge green d-live-badge">Live</span>
            )}
            <div className="d-search-wrap" ref={searchRef}>
              <button
                type="button"
                className={`d-icon-btn${search ? " active" : ""}`}
                aria-label="Search"
                aria-expanded={search}
                onClick={() => setSearch((v) => !v)}
              >
                <i className="fa-regular fa-magnifying-glass"></i>
              </button>
              {search && (
                <form
                  className="d-search-pop"
                  role="search"
                  onSubmit={(e) => {
                    e.preventDefault();
                    setSearch(false);
                    const q = searchText.trim();
                    router.push(q ? `/dashboard/installments?q=${encodeURIComponent(q)}` : "/dashboard/installments");
                  }}
                >
                  <i className="fa-regular fa-magnifying-glass"></i>
                  <input type="search" placeholder="Search plans: customer, item or plan ID" aria-label="Search plans" value={searchText} onChange={(e) => setSearchText(e.target.value)} autoFocus />
                </form>
              )}
            </div>
            <button type="button" className="d-icon-btn" title="No notifications yet" aria-label="Notifications" onClick={() => toast("No notifications yet")}>
              <i className="fa-regular fa-bell"></i>
            </button>
            <div className="dropdown" ref={menuRef}>
              <button type="button" className="d-user" aria-label="Account menu" aria-expanded={menu} onClick={() => setMenu((m) => !m)}>
                <span className="d-avatar">{initials(merchant.businessName)}</span>
                <span>{merchant.businessName}</span>
              </button>
              <ul className={`dropdown-menu dropdown-menu-end border-0 shadow${menu ? " show" : ""}`} style={menu ? { position: "absolute", right: 0, top: "calc(100% + 8px)" } : undefined}>
                <li className="px-3 py-2 fs-13">
                  Signed in as
                  <b className="d-block text-dark text-truncate" style={{ maxWidth: 220 }}>{user.email}</b>
                </li>
                <li><hr className="dropdown-divider" /></li>
                <li><Link className="dropdown-item" href="/dashboard/settings" onClick={() => setMenu(false)}>Business settings</Link></li>
                <li><Link className="dropdown-item" href="/dashboard/team" onClick={() => setMenu(false)}>Team</Link></li>
                <li><hr className="dropdown-divider" /></li>
                <li><button type="button" className="dropdown-item text-danger" onClick={logout}>Sign out</button></li>
              </ul>
            </div>
          </div>
          {!live && (
            <div className="d-banner">
              <i className="fa-regular fa-flask"></i>
              <span>
                <b>Sandbox mode.</b> You&apos;re using test keys. No real money moves.
                {merchant.status === "PENDING_REVIEW" && " Your business is being reviewed for live mode."}
              </span>
              <a href="#" onClick={(e) => { e.preventDefault(); goLive(); }}>Switch to live</a>
            </div>
          )}
          {merchant.status === "REJECTED" && merchant.reviewNote && (
            <div className="d-banner d-banner-warn">
              <i className="fa-regular fa-circle-exclamation"></i>
              <span>
                <b>Changes needed before live mode:</b> {merchant.reviewNote} Fix this, then submit again from your overview.
              </span>
            </div>
          )}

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
    </DashboardContext.Provider>
  );
}
