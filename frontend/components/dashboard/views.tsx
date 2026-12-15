"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { api, ApiError, setDashboardMode, type Merchant, type ProductKey } from "@/lib/api";
import { confirmAction, showError, showFieldErrors, showInfo, type FieldIssue } from "@/lib/alerts";
import { countryByCode, currencyByCode } from "@/lib/geo";
import { OUTLET_KINDS, WEEKDAYS } from "@/components/onboarding/product-setup";
import { PRODUCT_KEYS, PRODUCT_META, useDashboard } from "./dashboard-context";
import { AgreementCard, DiscoveryCard, DomainsCard, InstallmentsRulesCard, KeysCard, PriceProtectionCard } from "./installments-settings";
import { Empty, Head, Loading, ProductOff, Stat, Table, useLoad } from "./ui";
import { InstallmentsNumbers, RecentActivity } from "./plan-views";
import { WebhooksPane } from "./webhooks-settings";

export { CustomersView, InstallmentsView, PayoutsView, SandboxView } from "./plan-views";

/*
 * Dashboard pages (residem/app.html). Installments (plans, customers, payouts, sandbox) live in
 * plan-views.tsx and read real data. Affiliates and Harjota reports have no API yet, so those parts
 * show their empty state: the screen a new business sees before any data.
 */

const pctOf = (bps: number) => `${(bps / 100).toLocaleString("en", { maximumFractionDigits: 2 })}%`;

/** The next date that falls on a given weekday (0 = Sunday), counting from tomorrow. */
function nextWeekday(day: number) {
  const d = new Date();
  d.setDate(d.getDate() + (((day - d.getDay() + 7) % 7) || 7));
  return d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
}

// ==================================================================== OVERVIEW

interface Step {
  title: string;
  text: string;
  done: boolean;
  href?: string;
  action?: () => void;
  cta?: string;
}

export function OverviewView() {
  const { me, money, enableProduct, toast, reloadMe, overviewTab: tab, setOverviewTab: setTab } = useDashboard();
  const { merchant, user, checklist: c } = me;
  const on = (k: ProductKey) => merchant.enabledProducts.includes(k);
  const o = merchant.onboarding;
  const moneyProducts = on("installments") || on("affiliates");
  const canSubmit = user.role === "OWNER" || user.role === "ADMIN";

  const submitForReview = async () => {
    if (!c.readyToSubmit) {
      const missing = [
        !c.profile && "your business profile (phone and RC number)",
        !c.bank && "your payout bank account",
        !c.domain && "your website (Settings, Integration)",
        !c.testPlan && "one test checkout",
      ].filter(Boolean);
      return void showInfo(`Before we can review your business, add ${missing.join(", ")}.`, "Almost there");
    }
    if (!canSubmit) return void showInfo("Ask the owner or an admin of this business to submit it for review.", "Owners submit");
    const ok = await confirmAction(
      "Submit for review?",
      "The PennyVault team checks your business details, bank account and website, usually within two working days. Test mode keeps working while you wait.",
      "Submit",
    );
    if (!ok) return;
    try {
      await api("/v1/merchant/review/submit", { body: {} });
      await reloadMe();
      toast("Submitted. We'll email you when it's reviewed");
    } catch (e) {
      void showError((e as ApiError).message);
    }
  };

  const switchToLive = () => {
    setDashboardMode("live");
    window.location.reload();
  };

  const resend = async () => {
    try {
      await api("/v1/auth/resend-verification", { body: {} });
      toast(`We sent a new confirmation link to ${user.email}`);
    } catch (e) {
      void showError((e as ApiError).message);
    }
  };

  const steps: Step[] = [
    { title: "Complete your business profile", text: "Business name, industry, phone and RC number", done: c.profile, href: "/dashboard/settings#business", cta: "Complete" },
    { title: "Confirm your email", text: `We sent a link to ${user.email}`, done: user.emailVerified, action: resend, cta: "Resend" },
    ...(o.needsBank ? [{ title: "Add your bank for payouts", text: "We create your Paystack subaccount", done: o.bankDone, href: "/dashboard/payouts" }] : []),
    ...PRODUCT_KEYS.filter(on).map((k) => ({ title: `Set up ${PRODUCT_META[k].name}`, text: "Saved during sign-up. Change it any time.", done: o.setupDone.includes(k), href: PRODUCT_META[k].href })),
    ...(moneyProducts
      ? [{ title: "Add your website and install the script", text: "Add your website, then paste one script tag before </body>", done: c.domain, href: "/dashboard/settings#integration", cta: "Get code" }]
      : []),
    ...(on("installments") ? [{ title: "Run a test checkout", text: "Try the customer flow in sandbox mode", done: c.testPlan, href: "/dashboard/sandbox" }] : []),
    ...(on("affiliates") ? [{ title: "Invite your first affiliate", text: "Share your program with someone who sells for you", done: false, href: "/dashboard/affiliates" }] : []),
    ...(on("harjota") ? [{ title: "Record this week's sales and costs", text: "Your first report goes out at the start of next week", done: false, href: "/dashboard/harjota" }] : []),
    ...(moneyProducts
      ? [
          {
            title: merchant.status === "REJECTED" ? "Submit for review again" : "Submit for review",
            text: merchant.status === "PENDING_REVIEW" ? "Submitted. We'll email you when it's reviewed." : "PennyVault checks your details before real money moves",
            done: c.submitted,
            action: () => void submitForReview(),
            cta: "Submit",
          },
          {
            title: "Go live",
            text: merchant.liveEnabled ? "Switch to Live, create live keys and swap them into your script tag" : "Opens once your business is approved",
            done: me.mode === "live",
            action: merchant.liveEnabled ? switchToLive : () => void showInfo("Live mode opens once PennyVault approves your business.", "Not yet"),
            cta: "Switch to live",
          },
        ]
      : []),
  ];
  const done = steps.filter((s) => s.done).length;

  return (
    <>
      <Head title={<>Welcome, <span className="id-color">{user.name.split(" ")[0]}</span></>} text={`Here's what's happening across ${merchant.businessName}'s PennyVault products.`}>
        {on("installments") && (
          <Link href="/dashboard/sandbox" className="d-btn primary"><i className="fa-regular fa-flask"></i> Run a test checkout</Link>
        )}
      </Head>

      {tab === "overview" && (
        <>
          {/* products this business has switched on */}
          <div className="row g-3 mb-4">
            {PRODUCT_KEYS.map((k) => {
              const p = PRODUCT_META[k];
              return (
                <div className="col-md-4" key={k}>
                  <div className={`d-card d-product${on(k) ? " on" : ""}`}>
                    <div className="d-product-top">
                      <span className="d-chip"><i className={`fa-regular ${p.icon}`}></i></span>
                      <span className={`d-pstatus${on(k) ? " on" : ""}`}>{on(k) ? "Active" : "Not turned on"}</span>
                    </div>
                    <h4>{p.name}</h4>
                    <p>{p.blurb}</p>
                    {on(k) ? (
                      <button type="button" className="d-link fs-13 d-link-btn" onClick={() => setTab(k)}>View numbers <i className="fa-regular fa-arrow-right"></i></button>
                    ) : (
                      <button type="button" className="d-btn sm" onClick={() => void enableProduct(k)}>Turn on</button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="row g-3 mb-4">
            <div className="col-xl-7">
              <div className="d-card d-fixed">
                <div className="d-card-head">
                  <h4>Get started</h4>
                  <span className="fs-13">{done} of {steps.length} done</span>
                </div>
                <div className="d-fixed-scroll d-fixed-pad">
                  <ul className="d-steps">
                    {steps.map((s, i) => (
                      <li key={s.title} className={s.done ? "done" : undefined}>
                        <span className="d-dot">{s.done ? <i className="fa-regular fa-check"></i> : i + 1}</span>
                        <div className="d-step-text">
                          <b>{s.title}</b>
                          <span>{s.text}</span>
                        </div>
                        {s.done ? (
                          <span className="d-badge green">Done</span>
                        ) : s.action ? (
                          <button type="button" className="d-btn sm" onClick={s.action}>{s.cta ?? "Start"}</button>
                        ) : (
                          <Link className="d-btn sm" href={s.href ?? "#"}>{s.cta ?? "Start"}</Link>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>
            <div className="col-xl-5">
              <div className="d-card d-fixed">
                <div className="d-card-head">
                  <h4>Recent activity</h4>
                  <Link href="/dashboard/sandbox" className="d-link fs-13">Event log</Link>
                </div>
                <div className="d-fixed-scroll">
                  {on("installments") ? (
                    <RecentActivity />
                  ) : (
                    <div className="d-fixed-center h-100">
                      <Empty icon="fa-wave-square" title="No activity yet" text="Payments, new plans, referrals and reports will show up here." />
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        </>
      )}

      {tab === "installments" && on("installments") && <InstallmentsNumbers />}

      {tab === "affiliates" && on("affiliates") && (
        <>
          <div className="row g-3 mb-3">
            <div className="col-xl-3 col-sm-6"><Stat label="Affiliates" icon="fa-user-group" value="0" sub="0 waiting for approval" /></div>
            <div className="col-xl-3 col-sm-6"><Stat label="Clicks" icon="fa-arrow-pointer" value="0" sub="last 30 days" /></div>
            <div className="col-xl-3 col-sm-6"><Stat label="Referred sales" icon="fa-cart-shopping" value={money(0)} sub="last 30 days" /></div>
            <div className="col-xl-3 col-sm-6"><Stat label="Commission owed" icon="fa-money-bill-transfer" value={money(0)} sub="next payout" /></div>
          </div>
          <div className="d-card mb-4">
            <div className="d-card-head">
              <h4>Top affiliates</h4>
              <Link href="/dashboard/affiliates" className="d-link fs-13">View all</Link>
            </div>
            <Empty compact icon="fa-user-group" title="No affiliates yet" text="Share your join link and your best performers will show up here." />
          </div>
        </>
      )}

      {tab === "harjota" && on("harjota") && (
        <>
          <div className="row g-3 mb-3">
            <div className="col-xl-3 col-sm-6"><Stat label="Sales this week" icon="fa-store" value={money(0)} sub="across all outlets" /></div>
            <div className="col-xl-3 col-sm-6"><Stat label="Costs this week" icon="fa-receipt" value={money(0)} sub="recorded so far" /></div>
            <div className="col-xl-3 col-sm-6"><Stat label="Profit this week" icon="fa-scale-balanced" value="-" sub="needs sales and costs" /></div>
            <div className="col-xl-3 col-sm-6"><Stat label="Reports sent" icon="fa-envelope-open-text" value="0" sub="first one next week" /></div>
          </div>
          <div className="d-card mb-4">
            <div className="d-card-head">
              <h4>Latest report</h4>
              <Link href="/dashboard/harjota" className="d-link fs-13">Open Harjota</Link>
            </div>
            <Empty compact icon="fa-envelope-open-text" title="No report yet" text="Your first weekly report will appear here once it's sent." />
          </div>
        </>
      )}
    </>
  );
}

// ==================================================================== AFFILIATES

interface Program {
  programName: string;
  commissionType: "PERCENT" | "FIXED" | "PER_INSTALLMENT";
  commissionBps: number;
  commissionKobo: string | number;
  approval: "MANUAL" | "AUTO";
  payoutSchedule: "WEEKLY" | "MONTHLY";
  holdDays: number;
  cookieDays: number;
}

export function AffiliatesView() {
  const { me, money } = useDashboard();
  const on = me.merchant.enabledProducts.includes("affiliates");
  const { data: program, error, loading } = useLoad<Program | null>(on ? "/v1/merchant/affiliates/program" : null);

  const head = <Head title="Affiliate program" text="Sign up, track and pay the people who sell for you." />;
  if (!on) return <>{head}<ProductOff product="affiliates" /></>;

  const commission = program
    ? program.commissionType === "FIXED"
      ? `${money(program.commissionKobo)} per sale`
      : `${pctOf(program.commissionBps)} ${program.commissionType === "PER_INSTALLMENT" ? "of each installment" : "of each sale"}`
    : "";

  return (
    <>
      {head}
      <div className="row g-3 mb-3">
        <div className="col-xl-3 col-sm-6"><Stat label="Affiliates" icon="fa-user-group" value="0" sub="0 waiting for approval" /></div>
        <div className="col-xl-3 col-sm-6"><Stat label="Clicks" icon="fa-arrow-pointer" value="0" sub="last 30 days" /></div>
        <div className="col-xl-3 col-sm-6"><Stat label="Referred sales" icon="fa-cart-shopping" value={money(0)} sub="last 30 days" /></div>
        <div className="col-xl-3 col-sm-6"><Stat label="Commission owed" icon="fa-money-bill-transfer" value={money(0)} sub="next payout" /></div>
      </div>
      <div className="row g-3">
        <div className="col-xl-8">
          <div className="d-card">
            <div className="d-card-head"><h4>Affiliates</h4></div>
            <Table head={["Affiliate", "Joined", "Clicks", "Sales", "Earned", "Status"]} />
            <Empty icon="fa-user-plus" title="No affiliates yet" text="When people apply to promote your business they appear here for you to approve, with their tracked link and earnings." />
          </div>
        </div>
        <div className="col-xl-4">
          <div className="d-card">
            <div className="d-card-head"><h4>Your program</h4></div>
            <div className="d-card-body">
              {loading ? (
                <p className="fs-14 mb-0"><i className="fa-regular fa-spinner fa-spin id-color me-2"></i>Loading...</p>
              ) : error ? (
                <p className="fs-14 mb-0">{error}</p>
              ) : program ? (
                <div className="d-kv">
                  <div><small>Program name</small><b>{program.programName}</b></div>
                  <div><small>Commission</small><b>{commission}</b></div>
                  <div><small>New affiliates</small><b>{program.approval === "AUTO" ? "Approved automatically" : "You approve each one"}</b></div>
                  <div><small>Payouts</small><b>{program.payoutSchedule === "WEEKLY" ? "Weekly" : "Monthly"}, after {program.holdDays} days</b></div>
                  <div><small>Referral window</small><b>{program.cookieDays} days after a click</b></div>
                </div>
              ) : (
                <p className="fs-14 mb-0">No program saved yet.</p>
              )}
            </div>
          </div>
        </div>
      </div>
    </>
  );
}

// ==================================================================== HARJOTA

interface HarjotaSetupData {
  workspace: { weekStartsOn: number; reportEmail: string; costCategories: string[] } | null;
  outlets: { id: string; name: string; kind: string }[];
}

export function HarjotaView() {
  const { me, money } = useDashboard();
  const on = me.merchant.enabledProducts.includes("harjota");
  const { data, error, loading } = useLoad<HarjotaSetupData>(on ? "/v1/merchant/harjota/setup" : null);

  const head = <Head title="Weekly report" text="Harjota adds up every sales outlet and your costs into one weekly profit and loss." />;
  if (!on) return <>{head}<ProductOff product="harjota" /></>;
  if (loading) return <>{head}<Loading /></>;
  if (error || !data) return <>{head}<div className="d-card d-card-body fs-14">{error}</div></>;

  const ws = data.workspace;
  const kind = (k: string) => OUTLET_KINDS.find((x) => x.v === k);
  return (
    <>
      {head}
      <div className="row g-3 mb-3">
        <div className="col-xl-3 col-sm-6"><Stat label="Sales this week" icon="fa-store" value={money(0)} sub="across all outlets" /></div>
        <div className="col-xl-3 col-sm-6"><Stat label="Costs this week" icon="fa-receipt" value={money(0)} sub="recorded so far" /></div>
        <div className="col-xl-3 col-sm-6"><Stat label="Profit this week" icon="fa-scale-balanced" value="-" sub="needs sales and costs" /></div>
        <div className="col-xl-3 col-sm-6"><Stat label="Outlets" icon="fa-shop" value={String(data.outlets.length)} sub="in your report" /></div>
      </div>
      <div className="row g-3">
        <div className="col-xl-8">
          <div className="d-card mb-3">
            <div className="d-card-head"><h4>This week</h4>{ws && <span className="fs-13">Next report: {nextWeekday(ws.weekStartsOn)}</span>}</div>
            <Table head={["Outlet", "Sales", "Costs", "Profit"]} />
            <Empty icon="fa-chart-line" title="No numbers for this week yet" text={`Record sales and costs as they happen. Your first report goes to ${ws?.reportEmail ?? "your inbox"} on ${ws ? nextWeekday(ws.weekStartsOn) : "the first day of next week"}.`} />
          </div>
          <div className="d-card">
            <div className="d-card-head"><h4>Past reports</h4></div>
            <Empty compact icon="fa-envelope-open-text" title="No reports yet" text="Each weekly profit and loss report is kept here." />
          </div>
        </div>
        <div className="col-xl-4">
          <div className="d-card mb-3">
            <div className="d-card-head"><h4>Where you sell</h4><span className="fs-13">{data.outlets.length}</span></div>
            <ul className="d-outlets">
              {data.outlets.map((o) => (
                <li key={o.id}>
                  <span className="d-chip"><i className={`fa-regular ${kind(o.kind)?.icon ?? "fa-store"}`}></i></span>
                  <div><b>{o.name}</b><span>{kind(o.kind)?.label ?? o.kind}</span></div>
                </li>
              ))}
            </ul>
          </div>
          {ws && (
            <div className="d-card d-card-body">
              <h4 className="mb-3">Report settings</h4>
              <div className="d-kv">
                <div><small>Week starts</small><b>{WEEKDAYS[ws.weekStartsOn]}</b></div>
                <div><small>Sent to</small><b>{ws.reportEmail}</b></div>
                <div><small>Costs tracked</small><b>{ws.costCategories.length ? ws.costCategories.join(", ") : "None yet"}</b></div>
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );
}

// ==================================================================== SETTINGS

const INDUSTRIES = ["Automotive", "Real Estate", "Furniture", "Retail", "Food & Drink", "Fashion & Beauty", "Services"];

function BusinessForm() {
  const { me, setMerchant, toast } = useDashboard();
  const m = me.merchant;
  const known = !m.industry || INDUSTRIES.includes(m.industry);
  const [f, setF] = useState({
    businessName: m.businessName,
    industry: known ? (m.industry ?? "") : "Other",
    industryOther: known ? "" : (m.industry ?? ""),
    phone: m.phone ?? "",
    rcNumber: m.rcNumber ?? "",
  });
  const [invalid, setInvalid] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    setF((x) => ({ ...x, [k]: e.target.value }));
    setInvalid((i) => ({ ...i, [k]: false }));
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const issues: FieldIssue[] = [];
    if (f.businessName.trim().length < 2) issues.push({ field: "s-business", label: "Business name", message: "Enter your business name (at least 2 characters)." });
    if (f.industry === "Other" && f.industryOther.trim().length < 2) issues.push({ field: "s-industry-other", label: "Your industry", message: "Tell us what kind of business you run." });
    setInvalid({ businessName: f.businessName.trim().length < 2, industryOther: f.industry === "Other" && f.industryOther.trim().length < 2 });
    if (issues.length) return void showFieldErrors(issues);

    setBusy(true);
    try {
      const updated = await api<Merchant>("/v1/merchant/profile", {
        method: "PUT",
        body: {
          businessName: f.businessName.trim(),
          industry: (f.industry === "Other" ? f.industryOther.trim() : f.industry) || null,
          phone: f.phone.trim() || null,
          rcNumber: f.rcNumber.trim() || null,
        },
      });
      setMerchant(updated);
      toast("Business details saved");
    } catch (err) {
      const e = err as ApiError;
      const fe = Object.entries(e.fieldErrors);
      if (fe.length) void showFieldErrors(fe.map(([k, v]) => ({ field: `s-${k}`, label: k, message: v })));
      else void showError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const country = countryByCode(m.country);
  return (
    <form className="d-card d-card-body" style={{ maxWidth: 720 }} noValidate onSubmit={save}>
      <div className="row g-3">
        <div className="col-md-12 d-field" data-field="s-business">
          <label htmlFor="b-name">Business name</label>
          <input id="b-name" className={`d-input${invalid.businessName ? " is-invalid" : ""}`} value={f.businessName} onChange={set("businessName")} />
        </div>
        <div className="col-md-6 d-field">
          <label htmlFor="b-industry">Industry</label>
          <select id="b-industry" className="d-input" value={f.industry} onChange={set("industry")}>
            <option value="">Choose one</option>
            {INDUSTRIES.map((i) => <option key={i}>{i}</option>)}
            <option>Other</option>
          </select>
        </div>
        {f.industry === "Other" ? (
          <div className="col-md-6 d-field" data-field="s-industry-other">
            <label htmlFor="b-industry-other">Your industry</label>
            <input id="b-industry-other" className={`d-input${invalid.industryOther ? " is-invalid" : ""}`} maxLength={60} placeholder="e.g. Solar installation" value={f.industryOther} onChange={set("industryOther")} />
          </div>
        ) : (
          <div className="col-md-6 d-field">
            <label htmlFor="b-email">Work email</label>
            <input id="b-email" className="d-input" readOnly value={m.email} />
          </div>
        )}
        <div className="col-md-6 d-field" data-field="s-phone">
          <label htmlFor="b-phone">Phone number</label>
          <input id="b-phone" className="d-input" inputMode="tel" placeholder={`+${country?.dial ?? "234"}`} value={f.phone} onChange={set("phone")} />
        </div>
        <div className="col-md-6 d-field" data-field="s-rcNumber">
          <label htmlFor="b-rc">Business registration number</label>
          <input id="b-rc" className="d-input" placeholder="RC or BN number" value={f.rcNumber} onChange={set("rcNumber")} />
        </div>
        <div className="col-md-6 d-field">
          <label>Country</label>
          <div className="d-input pv-select-btn" style={{ backgroundImage: "none" }} aria-readonly="true">
            <span className="pv-select-code">{m.country}</span>
            <span className="pv-select-text">{country?.name ?? m.country}</span>
          </div>
        </div>
        <div className="col-md-6 d-field">
          <label>Currency</label>
          <div className="d-input pv-select-btn" style={{ backgroundImage: "none" }} aria-readonly="true">
            <span className="pv-select-code">{m.currency}</span>
            <span className="pv-select-text">{currencyByCode(m.currency)?.name ?? m.currency}</span>
          </div>
          <div className="d-hint">Country and currency are fixed once you have customers. Contact us to change them.</div>
        </div>
      </div>
      <button type="submit" className="d-btn primary" disabled={busy}>{busy ? "Saving..." : "Save changes"}</button>
    </form>
  );
}

function ProductsPane() {
  const { me, enableProduct } = useDashboard();
  const installmentsOn = me.merchant.enabledProducts.includes("installments");
  return (
    <div className="d-settings-col">
      <div className="d-card d-card-body mb-3">
        <h4 className="mb-1">Your products</h4>
        <p className="fs-14">Everything runs on the same account, script tag and bank details. Turn products on as you need them.</p>
        {PRODUCT_KEYS.map((k) => {
          const p = PRODUCT_META[k];
          const on = me.merchant.enabledProducts.includes(k);
          return (
            <div className="d-row-toggle d-prow" key={k}>
              <div className="d-flex align-items-center gap-3">
                <span className="d-chip"><i className={`fa-regular ${p.icon}`}></i></span>
                <div><b>{p.name}</b><span>{p.blurb}</span></div>
              </div>
              {on ? <span className="d-pstatus on">Active</span> : <button type="button" className="d-btn sm" onClick={() => void enableProduct(k)}>Turn on</button>}
            </div>
          );
        })}
      </div>
      {installmentsOn && (
        <>
          <InstallmentsRulesCard />
          <AgreementCard />
        </>
      )}
    </div>
  );
}

function IntegrationPane() {
  const { me } = useDashboard();
  const installmentsOn = me.merchant.enabledProducts.includes("installments");
  return (
    <div className="row g-3">
      <div className="col-lg-7">
        <KeysCard />
      </div>
      <div className="col-lg-5">
        {installmentsOn ? (
          <>
            <div className="mb-3"><DomainsCard /></div>
            <div className="mb-3"><DiscoveryCard /></div>
            <PriceProtectionCard />
          </>
        ) : (
          <DomainsCard />
        )}
      </div>
    </div>
  );
}

function BankPane() {
  const { me } = useDashboard();
  const { bank, onboarding } = me.merchant;
  return (
    <div className="d-card d-card-body" style={{ maxWidth: 720 }}>
      <div className="d-kv mb-3">
        <div><small>Bank</small><b>{bank?.bankName ?? "No bank added"}</b></div>
        <div><small>Account</small><b>{bank ? `•••• ${bank.accountNumberLast4}` : "-"}</b></div>
        <div><small>Paystack subaccount</small><b>{!onboarding.bankDone ? "Pending" : me.merchant.liveEnabled ? "Created (test and live)" : "Created (test)"}</b></div>
      </div>
      <p className="fs-14 mb-0">To change your settlement account, email <a className="d-link" href="mailto:hello@pennyvault.com">hello@pennyvault.com</a>. We re-verify the new account with Paystack before any money moves to it.</p>
    </div>
  );
}

const SETTINGS_TABS = [
  { id: "business", label: "Business" },
  { id: "products", label: "Products" },
  { id: "integration", label: "Integration" },
  { id: "webhooks", label: "Webhooks" },
  { id: "bank", label: "Bank account" },
] as const;
type SettingsTab = (typeof SETTINGS_TABS)[number]["id"];

export function SettingsView() {
  const [tab, setTab] = useState<SettingsTab>("business");
  // Deep links like /dashboard/settings#integration open that tab
  useEffect(() => {
    const pick = () => {
      const h = window.location.hash.slice(1);
      if (SETTINGS_TABS.some((t) => t.id === h)) setTab(h as SettingsTab);
    };
    pick();
    window.addEventListener("hashchange", pick);
    return () => window.removeEventListener("hashchange", pick);
  }, []);

  return (
    <>
      <Head title="Settings" text="Your business, products, integration and bank details." />
      <div className="d-tabs" role="tablist">
        {SETTINGS_TABS.map((t) => (
          <button
            type="button"
            role="tab"
            key={t.id}
            aria-selected={tab === t.id}
            className={tab === t.id ? "active" : undefined}
            onClick={() => {
              setTab(t.id);
              history.replaceState(null, "", `#${t.id}`);
            }}
          >
            {t.label}
          </button>
        ))}
      </div>
      {tab === "business" && <BusinessForm />}
      {tab === "products" && <ProductsPane />}
      {tab === "integration" && <IntegrationPane />}
      {tab === "webhooks" && <WebhooksPane />}
      {tab === "bank" && <BankPane />}
    </>
  );
}

// ==================================================================== TEAM

export function TeamView() {
  const { me, toast } = useDashboard();
  const { user } = me;
  return (
    <>
      <Head title="Team" text="People who can access this dashboard.">
        <button type="button" className="d-btn primary" onClick={() => toast("Team invites are coming soon")}><i className="fa-regular fa-user-plus"></i> Invite member</button>
      </Head>
      <div className="d-card">
        <Table head={["Member", "Email", "Role", "Status"]}>
          <tr>
            <td className="strong">
              <span className="d-avatar me-2" style={{ width: 32, height: 32, fontSize: 12 }}>{user.name.split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase()).join("")}</span>
              {user.name} (you)
            </td>
            <td>{user.email}</td>
            <td>{user.role[0] + user.role.slice(1).toLowerCase()}</td>
            <td>{user.emailVerified ? <span className="d-badge green">Active</span> : <span className="d-badge amber">Email not confirmed</span>}</td>
          </tr>
        </Table>
      </div>
    </>
  );
}
