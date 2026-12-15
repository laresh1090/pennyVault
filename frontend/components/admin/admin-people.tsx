"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api, ApiError } from "@/lib/api";
import { money } from "@/lib/money";
import { confirmAction, showError, showFieldErrors, showInfo, type FieldIssue } from "@/lib/alerts";
import Modal from "@/components/ui/modal";
import { Empty, Head, Loading, Table, useLoad } from "@/components/dashboard/ui";
import { useAdmin } from "./admin-shell";
import { day, ErrorCard, Pager, when, words } from "./admin-views";

/*
 * People in the staff console: PennyVault staff (Admin team, residem/admin.html #team), people on
 * merchant teams and buyers (Users), and the setup page a new staff member opens from their email.
 */

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("") || "?";

// ==================================================================== ADMIN TEAM

type StaffRole = "SUPER_ADMIN" | "OPS" | "FINANCE" | "SUPPORT";
const STAFF_ROLES: { id: StaffRole; label: string; text: string }[] = [
  { id: "SUPER_ADMIN", label: "Super admin", text: "Everything, including staff accounts and feature flags" },
  { id: "OPS", label: "Operations", text: "Review merchants, payments, users, failed jobs and emails" },
  { id: "FINANCE", label: "Finance", text: "Fees, refunds, settlements and reconciliation" },
  { id: "SUPPORT", label: "Support", text: "Read everything; help merchant teams and buyers with their accounts" },
];
const roleLabel = (r: StaffRole) => STAFF_ROLES.find((x) => x.id === r)?.label ?? r;

interface StaffMember {
  id: string;
  email: string;
  name: string;
  role: StaffRole;
  active: boolean;
  setUp: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

export function TeamView() {
  const { admin, can, toast } = useAdmin();
  const { data, error, reload } = useLoad<StaffMember[]>("/v1/admin/staff");
  const [inviting, setInviting] = useState(false);
  const [form, setForm] = useState({ name: "", email: "", role: "SUPPORT" as StaffRole });
  const [editing, setEditing] = useState<StaffMember | null>(null);
  const [role, setRole] = useState<StaffRole>("SUPPORT");
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState<{ name: string; url: string } | null>(null);

  const call = async <T,>(path: string, body: object, done: string, method?: string): Promise<T | null> => {
    setBusy(true);
    try {
      const r = await api<T>(path, { body, method });
      reload();
      toast(done);
      return r;
    } catch (e) {
      void showError((e as ApiError).message);
      return null;
    } finally {
      setBusy(false);
    }
  };

  const invite = async (e: React.FormEvent) => {
    e.preventDefault();
    const issues = [
      !form.name.trim() && { field: "st-name", label: "Name", message: "Enter their name" },
      !form.email.trim() && { field: "st-email", label: "Email", message: "Enter their work email" },
    ].filter((x): x is FieldIssue => Boolean(x));
    if (issues.length) return void showFieldErrors(issues);
    const r = await call<{ staff: StaffMember; setupLink: string }>("/v1/admin/staff", { name: form.name.trim(), email: form.email.trim(), role: form.role }, "Invite sent");
    if (r) {
      setInviting(false);
      setForm({ name: "", email: "", role: "SUPPORT" });
      setLink({ name: r.staff.name, url: r.setupLink });
    }
  };

  const reset = async (s: StaffMember) => {
    if (!(await confirmAction(`Reset ${s.name}'s sign-in?`, "Their password and authenticator are removed and they are signed out. They get a new setup link by email.", "Reset sign-in"))) return;
    const r = await call<{ setupLink: string }>(`/v1/admin/staff/${s.id}/reset`, {}, "Sign-in reset");
    if (r) setLink({ name: s.name, url: r.setupLink });
  };

  const resend = async (s: StaffMember) => {
    const r = await call<{ setupLink: string }>(`/v1/admin/staff/${s.id}/resend`, {}, "New setup link sent");
    if (r) setLink({ name: s.name, url: r.setupLink });
  };

  const toggle = async (s: StaffMember) => {
    if (s.active && !(await confirmAction(`Disable ${s.name}?`, "They are signed out at once and can't sign in until someone turns the account back on.", "Disable"))) return;
    await call(`/v1/admin/staff/${s.id}/${s.active ? "deactivate" : "activate"}`, {}, s.active ? "Disabled" : "Turned back on");
  };

  if (error) return <ErrorCard message={error} />;
  if (!data) return <Loading />;
  const manage = can("staff");

  return (
    <>
      <Head title="Admin team" text="PennyVault staff with access to this console.">
        {manage && <button type="button" className="d-btn primary" onClick={() => setInviting(true)}><i className="fa-regular fa-user-plus"></i> Invite admin</button>}
      </Head>
      <div className="d-card">
        <Table head={["Member", "Role", "Two-factor", "Status", "Last sign-in", ""]}>
          {data.map((s) => (
            <tr key={s.id}>
              <td className="strong">
                <div className="d-flex align-items-center">
                  <span className="d-avatar dark me-2" style={{ width: 32, height: 32, fontSize: 12 }}>{initials(s.name)}</span>
                  <div>{s.id === admin.id ? `${s.name} (you)` : s.name}<div className="fs-13 fw-normal">{s.email}</div></div>
                </div>
              </td>
              <td>{roleLabel(s.role)}</td>
              <td>{s.setUp ? <span className="d-badge green">On</span> : <span className="d-badge amber">Not set up</span>}</td>
              <td>{s.active ? <span className="d-badge green">Active</span> : <span className="d-badge red">Disabled</span>}</td>
              <td className="fs-13">{when(s.lastLoginAt)}</td>
              <td className="text-nowrap">
                {manage && s.id !== admin.id && (
                  <div className="d-flex gap-1 justify-content-end">
                    {s.active && <button type="button" className="d-btn sm" disabled={busy} onClick={() => { setRole(s.role); setEditing(s); }}>Role</button>}
                    {s.active && !s.setUp && <button type="button" className="d-btn sm" disabled={busy} onClick={() => void resend(s)}>Resend link</button>}
                    {s.active && s.setUp && <button type="button" className="d-btn sm" disabled={busy} onClick={() => void reset(s)}>Reset sign-in</button>}
                    <button type="button" className={`d-btn sm${s.active ? " danger" : ""}`} disabled={busy} onClick={() => void toggle(s)}>{s.active ? "Disable" : "Turn on"}</button>
                  </div>
                )}
              </td>
            </tr>
          ))}
        </Table>
      </div>
      {!manage && <p className="fs-13 mt-2">Only super admins can invite or change staff.</p>}

      <Modal
        open={inviting}
        title="Invite an admin"
        onClose={() => !busy && setInviting(false)}
        footer={<button type="submit" form="invite-form" className="d-btn primary" disabled={busy}>{busy ? "Sending..." : "Send invite"}</button>}
      >
        <form id="invite-form" noValidate onSubmit={invite}>
          <p className="fs-14">They get an email with a link to choose their own password and connect an authenticator app. You never see their password.</p>
          <div className="d-field" data-field="st-name">
            <label htmlFor="st-name">Name</label>
            <input id="st-name" className="d-input" maxLength={100} value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} />
          </div>
          <div className="d-field" data-field="st-email">
            <label htmlFor="st-email">Work email</label>
            <input id="st-email" className="d-input" type="email" value={form.email} onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))} />
          </div>
          <RolePicker value={form.role} onChange={(r) => setForm((f) => ({ ...f, role: r }))} />
        </form>
      </Modal>

      <Modal
        open={editing !== null}
        title={editing ? `Change ${editing.name}'s role` : ""}
        onClose={() => !busy && setEditing(null)}
        footer={
          <button type="button" className="d-btn primary" disabled={busy || role === editing?.role} onClick={async () => { if (editing && (await call(`/v1/admin/staff/${editing.id}`, { role }, "Role changed", "PUT"))) setEditing(null); }}>
            Save role
          </button>
        }
      >
        <RolePicker value={role} onChange={setRole} />
      </Modal>

      <Modal open={link !== null} title="Setup link" onClose={() => setLink(null)} footer={<button type="button" className="d-btn primary" onClick={() => setLink(null)}>Done</button>}>
        {link && (
          <>
            <p className="fs-14">We emailed this link to {link.name}. It works once, for 72 hours. If the email is slow, pass it to them over a private channel; anyone with it can set up the account.</p>
            <div className="d-field mb-0">
              <label htmlFor="setup-url">Link</label>
              <input id="setup-url" className="d-input" readOnly value={link.url} onFocus={(e) => e.target.select()} />
            </div>
            <button type="button" className="d-btn sm mt-2" onClick={() => void navigator.clipboard.writeText(link.url).then(() => toast("Link copied"))}>Copy link</button>
          </>
        )}
      </Modal>
    </>
  );
}

function RolePicker({ value, onChange }: { value: StaffRole; onChange: (r: StaffRole) => void }) {
  return (
    <fieldset className="d-field mb-0">
      <legend className="fs-14 fw-semibold mb-2">Role</legend>
      {STAFF_ROLES.map((r) => (
        <label key={r.id} className="d-flex gap-2 align-items-start mb-2 fs-14" style={{ cursor: "pointer" }}>
          <input type="radio" name="staff-role" className="mt-1" checked={value === r.id} onChange={() => onChange(r.id)} />
          <span><b>{r.label}</b><span className="d-block fs-13">{r.text}</span></span>
        </label>
      ))}
    </fieldset>
  );
}

// ==================================================================== USERS: merchant teams and buyers

type MerchantRole = "OWNER" | "ADMIN" | "FINANCE" | "SUPPORT" | "DEVELOPER";
const MERCHANT_ROLES: MerchantRole[] = ["OWNER", "ADMIN", "FINANCE", "SUPPORT", "DEVELOPER"];

interface Member {
  id: string;
  name: string;
  email: string;
  role: MerchantRole;
  active: boolean;
  invited: boolean;
  emailVerified: boolean;
  twoFactor: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  merchantId: string;
  merchant: string;
}

interface BuyerRow {
  id: string;
  mode: "test" | "live";
  name: string;
  email: string;
  phone: string | null;
  plans: number;
  createdAt: string;
}

export function UsersView({ tab: initialTab, merchantId }: { tab?: string; merchantId?: string }) {
  const [tab, setTab] = useState<"members" | "buyers">(initialTab === "buyers" ? "buyers" : "members");
  return (
    <>
      <Head title="Users" text="People on merchant teams, and buyers. Help them with sign-in and contact details; every change is in the audit log." />
      <div className="d-pills mb-3">
        <button type="button" className={tab === "members" ? "active" : undefined} onClick={() => setTab("members")}>Merchant teams</button>
        <button type="button" className={tab === "buyers" ? "active" : undefined} onClick={() => setTab("buyers")}>Buyers</button>
      </div>
      {tab === "members" ? <MembersList merchantId={merchantId} /> : <BuyersList />}
    </>
  );
}

type MemberDialog = null | { kind: "role"; m: Member };

function MembersList({ merchantId }: { merchantId?: string }) {
  const { can, toast } = useAdmin();
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [dialog, setDialog] = useState<MemberDialog>(null);
  const [role, setRole] = useState<MerchantRole>("SUPPORT");
  const [busy, setBusy] = useState(false);
  const params = new URLSearchParams({ page: String(page), ...(search ? { q: search } : {}), ...(merchantId ? { merchantId } : {}) });
  const { data, error, reload } = useLoad<{ users: Member[]; total: number; page: number; pages: number }>(`/v1/admin/users?${params}`);
  const manage = can("users");

  const act = async (m: Member, path: string, done: string, confirm?: [string, string, string]) => {
    if (confirm && !(await confirmAction(...confirm))) return;
    setBusy(true);
    try {
      await api(`/v1/admin/users/${m.id}/${path}`, { body: {} });
      reload();
      toast(done);
    } catch (e) {
      void showError((e as ApiError).message);
    } finally {
      setBusy(false);
    }
  };

  const saveRole = async () => {
    if (!dialog) return;
    setBusy(true);
    try {
      await api(`/v1/admin/users/${dialog.m.id}/role`, { method: "PUT", body: { role } });
      setDialog(null);
      reload();
      toast("Role changed");
    } catch (e) {
      void showError((e as ApiError).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="d-card">
      <div className="d-card-head flex-wrap gap-2">
        <h4>{merchantId ? "This merchant's team" : "Everyone on a merchant team"}</h4>
        <form className="d-filters" role="search" onSubmit={(e) => { e.preventDefault(); setSearch(q.trim()); setPage(1); }}>
          <input className="d-input" placeholder="Name, email or ID" aria-label="Search people" value={q} onChange={(e) => setQ(e.target.value)} />
        </form>
      </div>
      {error && <div className="d-card-body"><p className="fs-14 mb-0">{error}</p></div>}
      {!data && !error && <div className="d-card-body fs-14">Loading...</div>}
      {data && (data.users.length ? (
        <>
          <Table head={["Person", "Business", "Role", "Two-factor", "Last sign-in", ""]}>
            {data.users.map((m) => (
              <tr key={m.id}>
                <td className="strong">
                  {m.name}
                  <div className="fs-13 fw-normal">
                    {m.email}
                    {!m.active && " · disabled"}
                    {m.invited && " · invite not accepted"}
                    {!m.invited && !m.emailVerified && " · email not confirmed"}
                  </div>
                </td>
                <td><Link className="d-link" href={`/admin/merchants/${m.merchantId}`}>{m.merchant}</Link></td>
                <td>{words(m.role)}</td>
                <td>{m.twoFactor ? <span className="d-badge green">On</span> : <span className="d-badge">Off</span>}</td>
                <td className="fs-13">{day(m.lastLoginAt)}</td>
                <td>
                  {manage && (
                    <details className="d-menu">
                      <summary className="d-btn sm">Manage</summary>
                      <div className="d-menu-list">
                        <button type="button" disabled={busy} onClick={() => void act(m, "sign-out", "Signed out everywhere")}>Sign out everywhere</button>
                        {!m.invited && m.active && <button type="button" disabled={busy} onClick={() => void act(m, "send-password-reset", `Reset link emailed to ${m.email}`)}>Email a password reset link</button>}
                        {m.twoFactor && (
                          <button type="button" disabled={busy} onClick={() => void act(m, "reset-2fa", "Two-factor turned off", [`Turn off two-factor for ${m.name}?`, "Only do this after confirming who they are (they lost their phone). They are signed out and told by email.", "Turn off"])}>
                            Turn off two-factor
                          </button>
                        )}
                        {!m.emailVerified && !m.invited && <button type="button" disabled={busy} onClick={() => void act(m, "verify-email", "Email marked confirmed")}>Mark email confirmed</button>}
                        {m.active && <button type="button" disabled={busy} onClick={() => { setRole(m.role); setDialog({ kind: "role", m }); }}>Change role</button>}
                        {m.active ? (
                          <button type="button" className="danger" disabled={busy} onClick={() => void act(m, "deactivate", "Disabled", [`Disable ${m.name}?`, `They are signed out and can't use ${m.merchant}'s dashboard until turned back on.`, "Disable"])}>Disable</button>
                        ) : (
                          <button type="button" disabled={busy} onClick={() => void act(m, "activate", "Turned back on")}>Turn back on</button>
                        )}
                      </div>
                    </details>
                  )}
                </td>
              </tr>
            ))}
          </Table>
          <Pager page={data.page} pages={data.pages} total={data.total} onPage={setPage} />
        </>
      ) : (
        <Empty icon="fa-users" title="Nobody found" text={search ? "No one matches that search." : "People appear here when businesses sign up or invite their team."} />
      ))}

      <Modal
        open={dialog !== null}
        title={dialog ? `Change ${dialog.m.name}'s role at ${dialog.m.merchant}` : ""}
        onClose={() => !busy && setDialog(null)}
        footer={<button type="button" className="d-btn primary" disabled={busy || role === dialog?.m.role} onClick={() => void saveRole()}>Save role</button>}
      >
        <p className="fs-14">Usually the business changes roles itself. Do it here when, for example, the only owner has left.</p>
        <div className="d-field mb-0">
          <label htmlFor="m-role">Role</label>
          <select id="m-role" className="d-input" value={role} onChange={(e) => setRole(e.target.value as MerchantRole)}>
            {MERCHANT_ROLES.map((r) => <option key={r} value={r}>{words(r)}</option>)}
          </select>
        </div>
      </Modal>
    </div>
  );
}

function BuyersList() {
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const [mode, setMode] = useState<"" | "test" | "live">("");
  const [page, setPage] = useState(1);
  const params = new URLSearchParams({ page: String(page), ...(search ? { q: search } : {}), ...(mode ? { mode } : {}) });
  const { data, error } = useLoad<{ customers: BuyerRow[]; total: number; page: number; pages: number }>(`/v1/admin/customers?${params}`);
  return (
    <div className="d-card">
      <div className="d-card-head flex-wrap gap-2">
        <h4>Buyers</h4>
        <form className="d-filters" role="search" onSubmit={(e) => { e.preventDefault(); setSearch(q.trim()); setPage(1); }}>
          <select className="d-input" aria-label="Mode" value={mode} onChange={(e) => { setMode(e.target.value as typeof mode); setPage(1); }}>
            <option value="">Test and live</option>
            <option value="live">Live only</option>
            <option value="test">Test only</option>
          </select>
          <input className="d-input" placeholder="Name, email, phone or ID" aria-label="Search buyers" value={q} onChange={(e) => setQ(e.target.value)} />
        </form>
      </div>
      {error && <div className="d-card-body"><p className="fs-14 mb-0">{error}</p></div>}
      {!data && !error && <div className="d-card-body fs-14">Loading...</div>}
      {data && (data.customers.length ? (
        <>
          <Table head={["Buyer", "Phone", "Mode", "Plans", "First seen"]}>
            {data.customers.map((c) => (
              <tr key={c.id}>
                <td className="strong"><Link className="d-link" href={`/admin/users/buyers/${c.id}`}>{c.name}</Link><div className="fs-13 fw-normal">{c.email}</div></td>
                <td className="fs-13">{c.phone ?? "-"}</td>
                <td>{c.mode}</td>
                <td>{c.plans}</td>
                <td className="fs-13">{day(c.createdAt)}</td>
              </tr>
            ))}
          </Table>
          <Pager page={data.page} pages={data.pages} total={data.total} onPage={setPage} />
        </>
      ) : (
        <Empty icon="fa-user" title="No buyers found" text={search ? "No buyer matches that search." : "Buyers appear here after their first checkout."} />
      ))}
    </div>
  );
}

// ==================================================================== ONE BUYER

interface BuyerDetail {
  id: string;
  mode: "test" | "live";
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  emailVerifiedAt: string | null;
  remindEmail: boolean;
  remindSms: boolean;
  createdAt: string;
  cards: { id: string; last4: string; cardType: string | null; expMonth: string; expYear: string }[];
  plans: { id: string; merchantId: string; merchant: string; currency: string; itemName: string; totalKobo: string; amountPaidKobo: string; status: string; nextDueDate: string | null }[];
  payments: { id: string; reference: string; merchant: string; currency: string; kind: string; status: string; amountKobo: string; offline: boolean; needsReview: boolean; createdAt: string }[];
}

export function BuyerDetailView({ id }: { id: string }) {
  const { can, toast } = useAdmin();
  const { data, error, reload } = useLoad<BuyerDetail>(`/v1/admin/customers/${id}`);
  const [editing, setEditing] = useState(false);
  const [f, setF] = useState({ firstName: "", lastName: "", email: "", phone: "" });
  const [busy, setBusy] = useState(false);

  if (error) return <ErrorCard message={error} />;
  if (!data) return <Loading />;
  const c = data;

  const save = async () => {
    setBusy(true);
    try {
      await api(`/v1/admin/customers/${c.id}`, { method: "PUT", body: { firstName: f.firstName.trim(), lastName: f.lastName.trim(), email: f.email.trim(), phone: f.phone.trim() || null } });
      setEditing(false);
      reload();
      toast("Saved");
    } catch (e) {
      void showError((e as ApiError).message);
    } finally {
      setBusy(false);
    }
  };

  const signOut = async () => {
    try {
      await api(`/v1/admin/customers/${c.id}/sign-out`, { body: {} });
      toast("Signed out of the customer portal");
    } catch (e) {
      void showError((e as ApiError).message);
    }
  };

  return (
    <>
      <div className="d-crumb"><Link href="/admin/users?tab=buyers"><i className="fa-regular fa-arrow-left me-1"></i> Buyers</Link></div>
      <Head title={`${c.firstName} ${c.lastName}`} text={`${c.email} · ${c.mode} · ${c.id}`}>
        {can("users") && (
          <div className="d-flex gap-2">
            <button type="button" className="d-btn" onClick={() => { setF({ firstName: c.firstName, lastName: c.lastName, email: c.email, phone: c.phone ?? "" }); setEditing(true); }}>Fix contact details</button>
            <button type="button" className="d-btn" onClick={() => void signOut()}>Sign out of portal</button>
          </div>
        )}
      </Head>
      <div className="row g-3">
        <div className="col-xl-4">
          <div className="d-card d-card-body">
            <h4 className="mb-3">Details</h4>
            <dl className="d-kv-list">
              <dt>Phone</dt><dd>{c.phone ?? "-"}</dd>
              <dt>Email confirmed</dt><dd>{c.emailVerifiedAt ? day(c.emailVerifiedAt) : "No"}</dd>
              <dt>Reminders</dt><dd>{[c.remindEmail && "email", c.remindSms && "SMS"].filter(Boolean).join(", ") || "off"}</dd>
              <dt>Saved cards</dt><dd>{c.cards.length ? c.cards.map((k) => `${k.cardType ?? "card"} •••• ${k.last4} (${k.expMonth}/${k.expYear})`).join(", ") : "none"}</dd>
              <dt>First seen</dt><dd>{when(c.createdAt)}</dd>
            </dl>
          </div>
        </div>
        <div className="col-xl-8">
          <div className="d-card mb-3">
            <div className="d-card-head"><h4>Plans</h4></div>
            {c.plans.length ? (
              <Table head={["Item", "Merchant", "Paid", "Status", "Next due"]}>
                {c.plans.map((p) => (
                  <tr key={p.id}>
                    <td className="strong">{p.itemName}<div className="fs-13 fw-normal">{p.id}</div></td>
                    <td><Link className="d-link" href={`/admin/merchants/${p.merchantId}`}>{p.merchant}</Link></td>
                    <td className="num">{money(p.amountPaidKobo, p.currency)} of {money(p.totalKobo, p.currency)}</td>
                    <td>{words(p.status)}</td>
                    <td className="fs-13">{day(p.nextDueDate)}</td>
                  </tr>
                ))}
              </Table>
            ) : (
              <Empty compact icon="fa-file-invoice" title="No plans" text="This buyer started a checkout but never finished one." />
            )}
          </div>
          <div className="d-card">
            <div className="d-card-head"><h4>Recent payments</h4></div>
            {c.payments.length ? (
              <Table head={["When", "Merchant", "Kind", "Amount", "Status"]}>
                {c.payments.map((t) => (
                  <tr key={t.id}>
                    <td className="fs-13">{when(t.createdAt)}</td>
                    <td>{t.merchant}</td>
                    <td className="fs-13">{words(t.kind)}{t.offline && " · offline"}<div className="text-truncate" style={{ maxWidth: 160 }} title={t.reference}>{t.reference}</div></td>
                    <td className="num">{money(t.amountKobo, t.currency)}</td>
                    <td>{t.needsReview ? <span className="d-badge amber">Needs review</span> : words(t.status)}</td>
                  </tr>
                ))}
              </Table>
            ) : (
              <Empty compact icon="fa-receipt" title="No payments" text="Nothing paid yet." />
            )}
          </div>
        </div>
      </div>

      <Modal open={editing} title="Fix contact details" onClose={() => !busy && setEditing(false)} footer={<button type="button" className="d-btn primary" disabled={busy} onClick={() => void save()}>{busy ? "Saving..." : "Save"}</button>}>
        <p className="fs-14">For a typo made at checkout. Confirm who you are talking to first: receipts, reminders and portal codes go to these details. A new email has to be confirmed again, and the buyer is signed out of the portal.</p>
        <div className="row g-3">
          <div className="col-sm-6"><div className="d-field mb-0"><label htmlFor="b-first">First name</label><input id="b-first" className="d-input" value={f.firstName} onChange={(e) => setF((v) => ({ ...v, firstName: e.target.value }))} /></div></div>
          <div className="col-sm-6"><div className="d-field mb-0"><label htmlFor="b-last">Last name</label><input id="b-last" className="d-input" value={f.lastName} onChange={(e) => setF((v) => ({ ...v, lastName: e.target.value }))} /></div></div>
          <div className="col-12"><div className="d-field mb-0"><label htmlFor="b-email">Email</label><input id="b-email" type="email" className="d-input" value={f.email} onChange={(e) => setF((v) => ({ ...v, email: e.target.value }))} /></div></div>
          <div className="col-12"><div className="d-field mb-0"><label htmlFor="b-phone">Phone</label><input id="b-phone" className="d-input" inputMode="tel" value={f.phone} onChange={(e) => setF((v) => ({ ...v, phone: e.target.value }))} /></div></div>
        </div>
      </Modal>
    </>
  );
}

// ==================================================================== SETUP (from the invite email)

interface SetupInfo {
  email: string;
  name: string;
  role: StaffRole;
  secret: string;
  otpauthUrl: string;
}

/** A new staff member chooses a password and connects an authenticator app. */
export function AdminSetup({ token }: { token: string }) {
  const router = useRouter();
  const [info, setInfo] = useState<SetupInfo | null>(null);
  const [failed, setFailed] = useState<string | null>(token ? null : "This link is missing its code. Open it again from the email.");
  const [qr, setQr] = useState<string | null>(null);
  const [f, setF] = useState({ password: "", confirm: "", totp: "" });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!token) return;
    api<SetupInfo>(`/v1/admin/auth/setup/${encodeURIComponent(token)}`)
      .then(async (i) => {
        setInfo(i);
        const QR = await import("qrcode");
        setQr(await QR.toDataURL(i.otpauthUrl, { margin: 1, width: 200 }));
      })
      .catch((e: ApiError) => setFailed(e.message));
  }, [token]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const issues = [
      f.password.length < 12 && { field: "s-pass", label: "Password", message: "Use at least 12 characters" },
      f.password !== f.confirm && { field: "s-confirm", label: "Confirm password", message: "The two passwords are different" },
      !/^\d{6}$/.test(f.totp.trim()) && { field: "s-totp", label: "Code", message: "Enter the 6-digit code from your authenticator app" },
    ].filter((x): x is FieldIssue => Boolean(x));
    if (issues.length) return void showFieldErrors(issues);
    setBusy(true);
    try {
      await api("/v1/admin/auth/setup", { body: { token, password: f.password, totp: f.totp.trim() } });
      await showInfo("Your account is ready. Sign in with your email, your new password and a fresh code from the app.", "All set");
      router.replace("/admin/login");
    } catch (err) {
      setF((v) => ({ ...v, totp: "" }));
      void showError((err as ApiError).message, "Couldn't finish setup");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="d-loading">
      <div className="d-card d-card-body" style={{ width: "100%", maxWidth: 460 }}>
        <span className="pv-logo d-block mb-1">Penny<span>Vault</span></span>
        {failed ? (
          <>
            <h4 className="mt-3">This link doesn&apos;t work</h4>
            <p className="fs-14 mb-0">{failed}</p>
          </>
        ) : !info ? (
          <p className="fs-14 mt-3 mb-0"><i className="fa-regular fa-spinner fa-spin me-2"></i>Checking your link...</p>
        ) : (
          <form noValidate onSubmit={submit}>
            <p className="fs-14 mb-3">Hi {info.name}. Set up your staff account ({roleLabel(info.role)}) for {info.email}.</p>
            <div className="d-field" data-field="s-pass">
              <label htmlFor="s-pass">Choose a password</label>
              <input id="s-pass" className="d-input" type="password" autoComplete="new-password" value={f.password} onChange={(e) => setF((v) => ({ ...v, password: e.target.value }))} />
              <div className="d-hint">At least 12 characters.</div>
            </div>
            <div className="d-field" data-field="s-confirm">
              <label htmlFor="s-confirm">Type it again</label>
              <input id="s-confirm" className="d-input" type="password" autoComplete="new-password" value={f.confirm} onChange={(e) => setF((v) => ({ ...v, confirm: e.target.value }))} />
            </div>
            <h4 className="fs-15 mt-4 mb-2">Connect an authenticator app</h4>
            <p className="fs-14">Scan this with Google Authenticator, Microsoft Authenticator or 1Password. You need a code from it every time you sign in.</p>
            <div className="text-center mb-2">{qr ? <img src={qr} width={200} height={200} alt="QR code for your authenticator app" /> : <i className="fa-regular fa-spinner fa-spin"></i>}</div>
            <p className="fs-13 text-center">Can&apos;t scan? Enter this key: <code style={{ wordBreak: "break-all" }}>{info.secret}</code></p>
            <div className="d-field" data-field="s-totp">
              <label htmlFor="s-totp">Code from the app</label>
              <input id="s-totp" className="d-input" inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="123456" value={f.totp} onChange={(e) => setF((v) => ({ ...v, totp: e.target.value }))} />
            </div>
            <button type="submit" className="d-btn primary w-100" disabled={busy}>{busy ? "Saving..." : "Finish setup"}</button>
          </form>
        )}
      </div>
    </div>
  );
}
