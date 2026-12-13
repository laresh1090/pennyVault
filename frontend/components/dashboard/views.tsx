"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { api, ApiError, type Merchant, type ProductKey } from "@/lib/api";
import { widgetSnippet } from "@/lib/snippet";
import { showError, showFieldErrors, type FieldIssue } from "@/lib/alerts";
import { countryByCode, currencyByCode } from "@/lib/geo";
import CopyCode from "@/components/ui/copy-code";
import { OUTLET_KINDS, WEEKDAYS } from "@/components/onboarding/product-setup";
import { PRODUCT_KEYS, PRODUCT_META, useDashboard } from "./dashboard-context";

/*
 * Dashboard pages (residem/app.html). Plans, customers, payments, affiliates and reports have no
 * API yet, so those parts show their empty state: the screen a new business sees before any data.
 * Account, bank, keys and each product's setup are real.
 */

// ==================================================================== shared pieces

function Head({ title, text, children }: { title: React.ReactNode; text: string; children?: React.ReactNode }) {
  return (
    <div className="d-head">
      <div>
        <h2>{title}</h2>
        <p>{text}</p>
      </div>
      {children}
    </div>
  );
}

function Empty({ icon, title, text, children, compact }: { icon: string; title: string; text: string; children?: React.ReactNode; compact?: boolean }) {
  return (
    <div className={`d-empty${compact ? " p-3" : ""}`}>
      <div className="d-empty-icon"><i className={`fa-regular ${icon}`}></i></div>
      <h4>{title}</h4>
      <p>{text}</p>
      {children}
    </div>
  );
}

function Stat({ label, icon, value, sub }: { label: string; icon: string; value: React.ReactNode; sub: string }) {
  return (
    <div className="d-card d-stat">
      <div className="d-stat-top">
        {label} <span className="d-chip"><i className={`fa-regular ${icon}`}></i></span>
      </div>
      <div className="d-val">{value}</div>
      <div className="d-sub">{sub}</div>
    </div>
  );
}

function Table({ head, children }: { head: string[]; children?: React.ReactNode }) {
  return (
    <div className="d-table-wrap">
      <table className="d-table">
        <thead>
          <tr>
            {head.map((h) => (
              <th key={h} className={/^(Total|Amount|Plans|Total paid|Outstanding|Clicks|Sales|Earned)$/.test(h) ? "num" : undefined}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

/** Shown on a product's page when the business hasn't turned that product on. */
function ProductOff({ product }: { product: ProductKey }) {
  const { enableProduct } = useDashboard();
  const p = PRODUCT_META[product];
  return (
    <div className="d-card d-early">
      <div className="d-early-icon"><i className={`fa-regular ${p.icon}`}></i></div>
      <div>
        <h4>{p.name} isn&apos;t turned on yet</h4>
        <p>{p.blurb} Turn it on and we&apos;ll take you through a short setup. It uses the same account, script tag and bank details you already have.</p>
        <button type="button" className="d-btn primary" onClick={() => void enableProduct(product)}>
          <i className="fa-regular fa-plus"></i> Turn on {p.name}
        </button>
      </div>
    </div>
  );
}

function useLoad<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!path) return;
    let live = true;
    api<T>(path)
      .then((d) => live && setData(d))
      .catch((e: ApiError) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [path]);
  return { data, error, loading: Boolean(path) && !data && !error };
}

const Loading = () => (
  <div className="d-card d-card-body text-center fs-14">
    <i className="fa-regular fa-spinner fa-spin id-color me-2"></i>Loading...
  </div>
);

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
  const { me, money, enableProduct, toast, overviewTab: tab, setOverviewTab: setTab } = useDashboard();
  const { merchant, user } = me;
  const on = (k: ProductKey) => merchant.enabledProducts.includes(k);
  const o = merchant.onboarding;

  const resend = async () => {
    try {
      await api("/v1/auth/resend-verification", { body: {} });
      toast(`We sent a new confirmation link to ${user.email}`);
    } catch (e) {
      void showError((e as ApiError).message);
    }
  };

  const steps: Step[] = [
    { title: "Create your business profile", text: "Business name, industry and currency", done: true },
    { title: "Confirm your email", text: `We sent a link to ${user.email}`, done: user.emailVerified, action: resend, cta: "Resend" },
    ...(o.needsBank ? [{ title: "Add your bank for payouts", text: "We create your Paystack subaccount", done: o.bankDone, href: "/dashboard/payouts" }] : []),
    ...PRODUCT_KEYS.filter(on).map((k) => ({ title: `Set up ${PRODUCT_META[k].name}`, text: "Saved during sign-up. Change it any time.", done: o.setupDone.includes(k), href: PRODUCT_META[k].href })),
    ...(on("installments") || on("affiliates")
      ? [{ title: "Install the script on your website", text: "Paste one script tag before </body>", done: false, href: "/dashboard/settings#integration", cta: "Get code" }]
      : []),
    ...(on("installments") ? [{ title: "Run a test checkout", text: "Try the customer flow in sandbox mode", done: false, href: "/dashboard/sandbox" }] : []),
    ...(on("affiliates") ? [{ title: "Invite your first affiliate", text: "Share your program with someone who sells for you", done: false, href: "/dashboard/affiliates" }] : []),
    ...(on("harjota") ? [{ title: "Record this week's sales and costs", text: "Your first report goes out at the start of next week", done: false, href: "/dashboard/harjota" }] : []),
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
                <div className="d-fixed-scroll d-fixed-center">
                  <Empty icon="fa-wave-square" title="No activity yet" text="Payments, new plans, referrals and reports will show up here." />
                </div>
              </div>
            </div>
          </div>
        </>
      )}

      {tab === "installments" && on("installments") && (
        <>
          <div className="row g-3 mb-3">
            <div className="col-xl-3 col-sm-6"><Stat label="Total collected" icon="fa-sack-dollar" value={money(0)} sub="in sandbox" /></div>
            <div className="col-xl-3 col-sm-6"><Stat label="Active plans" icon="fa-calendar-check" value="0" sub="0 completed" /></div>
            <div className="col-xl-3 col-sm-6"><Stat label="Due in next 30 days" icon="fa-clock" value={money(0)} sub="expected collections" /></div>
            <div className="col-xl-3 col-sm-6"><Stat label="Outstanding" icon="fa-hourglass-half" value={money(0)} sub="still to be paid" /></div>
          </div>
          <div className="d-card mb-4">
            <div className="d-card-head">
              <h4>Upcoming payments</h4>
              <Link href="/dashboard/installments" className="d-link fs-13">View all</Link>
            </div>
            <Empty compact icon="fa-calendar" title="Nothing due" text="Upcoming customer payments will appear here." />
          </div>
        </>
      )}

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

// ==================================================================== INSTALLMENTS

export function InstallmentsView() {
  const { me, toast } = useDashboard();
  const [filter, setFilter] = useState("all");
  if (!me.merchant.enabledProducts.includes("installments")) {
    return (
      <>
        <Head title="Installments" text="Every customer plan, its payments and what's due next." />
        <ProductOff product="installments" />
      </>
    );
  }
  return (
    <>
      <Head title="Installments" text="Every customer plan, its payments and what's due next.">
        <button type="button" className="d-btn" onClick={() => toast("No plans to export yet")}><i className="fa-regular fa-download"></i> Export CSV</button>
      </Head>
      <div className="d-card">
        <div className="d-card-head flex-wrap">
          <div className="d-pills">
            {["all", "active", "completed", "cancelled"].map((f) => (
              <button type="button" key={f} className={filter === f ? "active" : undefined} onClick={() => setFilter(f)}>
                {f[0].toUpperCase() + f.slice(1)}
              </button>
            ))}
          </div>
          <input className="d-input" style={{ maxWidth: 260, padding: "8px 12px" }} placeholder="Search customer or item" aria-label="Search plans" />
        </div>
        <Table head={["Customer", "Item", "Total", "Progress", "Next due", "Status"]} />
        <Empty icon="fa-calendar-check" title={filter === "all" ? "No installment plans yet" : `No ${filter} plans`} text='Plans appear here when customers choose "Pay in installments" on your website.'>
          <Link href="/dashboard/sandbox" className="d-btn primary">Create a test plan</Link>
        </Empty>
      </div>
    </>
  );
}

export function CustomersView() {
  const { me } = useDashboard();
  return (
    <>
      <Head title="Customers" text="People who have checked out with PennyVault. Verified by one-time code." />
      {me.merchant.enabledProducts.includes("installments") ? (
        <div className="d-card">
          <Table head={["Customer", "Phone", "Email", "Plans", "Total paid", "Outstanding"]} />
          <Empty icon="fa-users" title="No customers yet" text="Customers are added automatically when they start a payment plan." />
        </div>
      ) : (
        <ProductOff product="installments" />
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

// ==================================================================== PAYOUTS

export function PayoutsView() {
  const { me, money } = useDashboard();
  const { merchant } = me;
  const bank = merchant.bank;
  return (
    <>
      <Head title="Payouts" text="Your share of each payment is settled to your bank through your Paystack subaccount." />
      <div className="row g-3 mb-3">
        <div className="col-lg-5">
          <div className="d-card d-card-body d-hero-card">
            <div className="fs-14">Settlement account</div>
            <h3 className="mt-1 mb-1">{bank?.bankName ?? "No bank added"}</h3>
            <div className="fs-14 mb-3">{bank ? `•••• ${bank.accountNumberLast4} · ${bank.accountName ?? merchant.businessName}` : merchant.onboarding.needsBank ? "Add your bank to receive payouts" : "Not needed for Harjota on its own"}</div>
            <div className="d-flex justify-content-between fs-14"><span>Paystack subaccount</span><b className="text-white">{merchant.onboarding.bankDone ? "Created (test)" : "Pending"}</b></div>
            <div className="d-flex justify-content-between fs-14 mt-1"><span>Settlement</span><b className="text-white">Automatic</b></div>
          </div>
        </div>
        <div className="col-lg-7">
          <div className="row g-3 h-100">
            <div className="col-sm-6"><Stat label="Collected" icon="fa-arrow-down" value={money(0)} sub="in sandbox" /></div>
            <div className="col-sm-6"><Stat label="Payments" icon="fa-receipt" value="0" sub="successful payments" /></div>
          </div>
        </div>
      </div>
      <div className="d-card">
        <div className="d-card-head"><h4>Collections</h4><span className="fs-13">Fees are deducted automatically by the split.</span></div>
        <Table head={["Date", "Customer", "Item", "Reference", "Amount", "Status"]} />
        <Empty icon="fa-building-columns" title="No payouts yet" text="Settlements will be listed here once customers start paying." />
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
  return (
    <div className="d-card d-card-body" style={{ maxWidth: 720 }}>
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
  );
}

function IntegrationPane() {
  const { data: keys, error } = useLoad<{ mode: string; publicKey: string; secretKeyHint: string }[]>("/v1/merchant/keys");
  const test = keys?.find((k) => k.mode === "test");
  return (
    <div className="row g-3">
      <div className="col-lg-7">
        <div className="d-card d-card-body">
          <h4 className="mb-1">Script tag</h4>
          <p className="fs-14">Paste before <code className="pv-inline">&lt;/body&gt;</code> on your website. It powers every PennyVault product you turn on.</p>
          <CopyCode code={widgetSnippet(test?.publicKey ?? "pk_test_...")} />
          <Link href="/docs#install" className="d-link fs-14 d-inline-block mt-3">Platform guides <i className="fa-regular fa-arrow-right"></i></Link>
        </div>
      </div>
      <div className="col-lg-5">
        <div className="d-card d-card-body">
          <h4 className="mb-3">API keys</h4>
          {error && <p className="fs-14">{error}</p>}
          <div className="d-field">
            <label>Public key (sandbox)</label>
            <div className="d-key"><span>{test?.publicKey ?? "Loading..."}</span></div>
          </div>
          <div className="d-field mb-0">
            <label>Secret key (sandbox)</label>
            <div className="d-key"><span>{test?.secretKeyHint ?? "Loading..."}</span></div>
            <div className="d-hint"><i className="fa-regular fa-triangle-exclamation me-1" style={{ color: "var(--d-amber)" }}></i>Never put your secret key in website code.</div>
          </div>
        </div>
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
        <div><small>Paystack subaccount</small><b>{onboarding.bankDone ? "Created (test)" : "Pending"}</b></div>
      </div>
      <p className="fs-14 mb-0">To change your settlement account, email <a className="d-link" href="mailto:hello@pennyvault.com">hello@pennyvault.com</a>. We re-verify the new account with Paystack before any money moves to it.</p>
    </div>
  );
}

const SETTINGS_TABS = [
  { id: "business", label: "Business" },
  { id: "products", label: "Products" },
  { id: "integration", label: "Integration" },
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

// ==================================================================== SANDBOX

export function SandboxView() {
  const { me, toast } = useDashboard();
  const inst = me.merchant.enabledProducts.includes("installments");
  return (
    <>
      <Head title="Sandbox testing" text="Go through checkout exactly as your customer would, then watch webhooks fire." />
      <div className="row g-3">
        <div className="col-xl-5">
          <div className="d-card d-card-body mb-3">
            <h4 className="mb-1">1. Test checkout</h4>
            <p className="fs-14">{inst ? "Opens the checkout page your customers see, using your sandbox keys." : "Test checkout is part of Installments. Turn it on in Settings to try it."}</p>
            <div className="d-field"><label htmlFor="t-item">Product name</label><input id="t-item" className="d-input" defaultValue="Toyota Corolla 2019" disabled={!inst} /></div>
            <div className="d-field"><label htmlFor="t-price">Price ({me.merchant.currency})</label><input id="t-price" className="d-input" defaultValue="1,000,000" inputMode="numeric" disabled={!inst} /></div>
            <button type="button" className="d-btn primary block" disabled={!inst} onClick={() => toast("Test checkout opens once the checkout page is connected")}>
              <i className="fa-regular fa-arrow-up-right-from-square"></i> Open test checkout
            </button>
          </div>
          <div className="d-card d-card-body">
            <h4 className="mb-1">2. Simulate payments</h4>
            <p className="fs-14">Collect the next installment on your latest active test plan.</p>
            <button type="button" className="d-btn block" disabled={!inst} onClick={() => toast("Create a test plan first")}><i className="fa-regular fa-forward"></i> Collect next payment</button>
            <div className="d-kv mt-3"><div><small>Test card</small><b>4084 0840 8408 4081</b></div><div><small>Test OTP</small><b>123456</b></div></div>
          </div>
        </div>
        <div className="col-xl-7">
          <div className="d-card">
            <div className="d-card-head"><h4>Event log</h4></div>
            <div className="d-card-body">
              <div className="d-log"><div className="none">No events yet. Open a test checkout to see webhooks fire.</div></div>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
