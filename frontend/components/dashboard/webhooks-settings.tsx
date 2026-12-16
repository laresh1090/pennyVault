"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { api, ApiError } from "@/lib/api";
import { confirmAction, showError } from "@/lib/alerts";
import CopyCode from "@/components/ui/copy-code";
import Modal from "@/components/ui/modal";
import { useDashboard } from "./dashboard-context";

/*
 * Settings → Webhooks: addresses on the store's own server that receive signed events
 * (plan.created, payment.succeeded...), fed by /v1/merchant/webhooks. Sandbox only for now,
 * like the rest of the dashboard.
 */

interface Endpoint {
  id: string;
  url: string;
  description: string | null;
  events: string[];
  active: boolean;
  createdAt: string;
  last?: { status: string; at: string } | null;
  failing?: number;
}

interface Delivery {
  id: string;
  eventId: string;
  event: string;
  status: "pending" | "delivered" | "failed";
  attempts: number;
  responseCode: number | null;
  error: string | null;
  durationMs: number | null;
  nextAttemptAt: string | null;
  deliveredAt: string | null;
  createdAt: string;
  payload?: unknown;
}

interface List {
  endpoints: Endpoint[];
  events: string[];
  max: number;
}

const EVENT_TEXT: Record<string, string> = {
  "plan.created": "A buyer paid the first installment and the plan started",
  "payment.succeeded": "Any payment on a plan went through",
  "payment.failed": "A charge was declined, or the buyer left a payment unfinished",
  "payment.voided": "You undid a payment you recorded by hand",
  "payment.refunded": "A refund reached the buyer",
  "payment.refund_failed": "Paystack couldn't complete a refund",
  "plan.completed": "The last payment was made",
  "plan.paid_off": "The buyer paid everything off early",
  "plan.defaulted": "Payments stayed late past your grace days",
  "plan.cancelled": "You cancelled the plan",
  "plan.sent_to_collections": "A defaulted plan went to your collections partner",
  "plan.written_off": "A defaulted plan was closed and the rest written off",
};

const STATUS_BADGE: Record<Delivery["status"], [string, string]> = {
  delivered: ["green", "Delivered"],
  pending: ["amber", "Retrying"],
  failed: ["red", "Failed"],
};

const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" });

const VERIFY_SNIPPET = `// Node.js (Express): check every event before trusting it
import crypto from "node:crypto";

app.post("/pennyvault/webhooks", express.raw({ type: "application/json" }), (req, res) => {
  const header = req.get("X-PennyVault-Signature") ?? ""; // t=...,v1=...
  const parts = Object.fromEntries(header.split(",").map((p) => p.trim().split("=")));
  const expected = crypto.createHmac("sha256", process.env.PENNYVAULT_WEBHOOK_SECRET)
    .update(\`\${parts.t}.\${req.body}\`).digest("hex");
  const fresh = Math.abs(Date.now() / 1000 - Number(parts.t)) < 300;
  if (!fresh || !parts.v1 || !crypto.timingSafeEqual(Buffer.from(parts.v1), Buffer.from(expected)))
    return res.status(400).end();
  const event = JSON.parse(req.body);
  // event.id is the same on every retry: skip ids you already handled
  res.status(200).end(); // answer fast, do slow work afterwards
});`;

export function WebhooksPane() {
  const { me, toast } = useDashboard();
  const canEdit = ["OWNER", "ADMIN", "DEVELOPER"].includes(me.user.role);
  const [list, setList] = useState<List | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Endpoint | "new" | null>(null);
  const [secret, setSecret] = useState<{ url: string; secret: string; fresh: boolean } | null>(null);
  const [log, setLog] = useState<Endpoint | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(() => {
    api<List>("/v1/merchant/webhooks")
      .then((l) => {
        setList(l);
        setError(null);
      })
      .catch((e: ApiError) => setError(e.status === 403 ? "Only owners, admins and developers can manage webhooks." : e.message));
  }, []);
  useEffect(load, [load]);

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try {
      await fn();
    } catch (e) {
      await showError((e as ApiError).message);
    } finally {
      setBusy(null);
    }
  };

  const test = (ep: Endpoint) =>
    run(`test-${ep.id}`, async () => {
      const r = await api<{ delivery: Delivery }>(`/v1/merchant/webhooks/${ep.id}/test`, { body: {} });
      if (r.delivery.status === "delivered") toast(`Test event delivered (${r.delivery.responseCode}, ${r.delivery.durationMs} ms)`);
      else await showError(r.delivery.error ?? "Your endpoint didn't accept the test event.", "Test event not delivered");
      load();
    });

  const reveal = (ep: Endpoint) =>
    run(`secret-${ep.id}`, async () => {
      const r = await api<{ secret: string }>(`/v1/merchant/webhooks/${ep.id}/secret`);
      setSecret({ url: ep.url, secret: r.secret, fresh: false });
    });

  const roll = async (ep: Endpoint) => {
    const ok = await confirmAction("Make a new signing secret?", "The current secret stops working straight away: events are signed with the new one from now on. Update your server first if you can.", "Make a new secret");
    if (!ok) return;
    await run(`roll-${ep.id}`, async () => {
      const r = await api<{ secret: string }>(`/v1/merchant/webhooks/${ep.id}/roll-secret`, { body: {} });
      setSecret({ url: ep.url, secret: r.secret, fresh: true });
    });
  };

  const toggle = (ep: Endpoint) =>
    run(`toggle-${ep.id}`, async () => {
      await api(`/v1/merchant/webhooks/${ep.id}`, { method: "PATCH", body: { active: !ep.active } });
      toast(ep.active ? "Endpoint turned off" : "Endpoint turned on");
      load();
    });

  const remove = async (ep: Endpoint) => {
    const ok = await confirmAction("Remove this endpoint?", `${ep.url} will get no more events, and its delivery log is deleted.`, "Remove");
    if (!ok) return;
    await run(`del-${ep.id}`, async () => {
      await api(`/v1/merchant/webhooks/${ep.id}`, { method: "DELETE" });
      toast("Endpoint removed");
      load();
    });
  };

  const spin = (key: string, icon: string) => <i className={`fa-regular ${busy === key ? "fa-spinner fa-spin" : icon}`}></i>;

  return (
    <div className="row g-3">
      <div className="col-lg-7">
        <div className="d-card d-card-body">
          <div className="d-flex align-items-center justify-content-between gap-2 mb-2">
            <h4 className="mb-0">Webhook endpoints</h4>
            {canEdit && list && (
              <button type="button" className="d-btn sm primary" disabled={list.endpoints.length >= list.max} onClick={() => setEditing("new")}>
                <i className="fa-regular fa-plus"></i> Add endpoint
              </button>
            )}
          </div>
          <p className="fs-14">We send a signed POST to these addresses on your server when something happens to a plan. Failed sends are tried again after 1 minute, 5 minutes, 30 minutes, 2 hours, 6 hours and 24 hours.</p>
          {error && <p className="fs-14 mb-0">{error}</p>}
          {!list && !error && <p className="fs-14 mb-0"><i className="fa-regular fa-spinner fa-spin id-color me-2"></i>Loading...</p>}
          {list && !list.endpoints.length && (
            <div className="d-empty p-3">
              <div className="d-empty-icon"><i className="fa-regular fa-plug"></i></div>
              <h4>No endpoints yet</h4>
              <p>Add the address of a route on your server, for example https://yourshop.com/pennyvault/webhooks.</p>
            </div>
          )}
          {list?.endpoints.map((ep) => (
            <div key={ep.id} className="border rounded-3 p-3 mb-2" style={{ borderColor: "var(--d-line)" }}>
              <div className="d-flex align-items-start justify-content-between gap-2">
                <div style={{ minWidth: 0 }}>
                  <b className="text-dark d-block text-break">{ep.url}</b>
                  <span className="fs-13">
                    {ep.description ? `${ep.description} · ` : ""}
                    {ep.events.length ? ep.events.join(", ") : "All events"}
                  </span>
                </div>
                <span className={`d-badge ${ep.active ? "green" : ""}`}>{ep.active ? "On" : "Off"}</span>
              </div>
              <div className="fs-13 mt-1">
                {ep.last ? (
                  <>
                    Last send: <span className={`d-badge ${STATUS_BADGE[ep.last.status as Delivery["status"]]?.[0] ?? ""}`}>{STATUS_BADGE[ep.last.status as Delivery["status"]]?.[1] ?? ep.last.status}</span> {when(ep.last.at)}
                  </>
                ) : (
                  "Nothing sent yet"
                )}
                {Boolean(ep.failing) && <span className="text-danger ms-2">{ep.failing} failed in the last 7 days</span>}
              </div>
              {canEdit && (
                <div className="d-flex flex-wrap gap-2 mt-2">
                  <button type="button" className="d-btn sm" disabled={busy !== null || !ep.active} onClick={() => void test(ep)}>
                    {spin(`test-${ep.id}`, "fa-paper-plane")} Send test
                  </button>
                  <button type="button" className="d-btn sm" onClick={() => setLog(ep)}>
                    <i className="fa-regular fa-list"></i> Delivery log
                  </button>
                  <button type="button" className="d-btn sm" disabled={busy !== null} onClick={() => void reveal(ep)}>
                    {spin(`secret-${ep.id}`, "fa-key")} Signing secret
                  </button>
                  <button type="button" className="d-btn sm" onClick={() => setEditing(ep)}>
                    <i className="fa-regular fa-pen"></i> Edit
                  </button>
                  <button type="button" className="d-btn sm" disabled={busy !== null} onClick={() => void toggle(ep)}>
                    {spin(`toggle-${ep.id}`, ep.active ? "fa-pause" : "fa-play")} {ep.active ? "Turn off" : "Turn on"}
                  </button>
                  <button type="button" className="d-btn sm danger" disabled={busy !== null} onClick={() => void remove(ep)}>
                    {spin(`del-${ep.id}`, "fa-trash")} Remove
                  </button>
                </div>
              )}
              {canEdit && (
                <button type="button" className="d-link fs-13 border-0 bg-transparent p-0 mt-2" disabled={busy !== null} onClick={() => void roll(ep)}>
                  Make a new signing secret
                </button>
              )}
            </div>
          ))}
        </div>
      </div>

      <div className="col-lg-5">
        <div className="d-card d-card-body mb-3">
          <h4 className="mb-2">Events</h4>
          <ul className="list-unstyled fs-14 mb-0">
            {Object.entries(EVENT_TEXT).map(([k, v]) => (
              <li key={k} className="mb-1">
                <code className="pv-inline">{k}</code> {v}
              </li>
            ))}
          </ul>
        </div>
        <div className="d-card d-card-body">
          <h4 className="mb-2">Check the signature</h4>
          <p className="fs-14">
            Every event has a <code className="pv-inline">X-PennyVault-Signature</code> header. Check it with your endpoint&apos;s signing secret before you trust the event.
          </p>
          <CopyCode code={VERIFY_SNIPPET} />
          <Link href="/docs#webhooks" className="d-link fs-14 d-inline-block mt-3">
            Webhooks and the server API <i className="fa-regular fa-arrow-right"></i>
          </Link>
        </div>
      </div>

      {editing && list && (
        <EndpointForm
          endpoint={editing === "new" ? null : editing}
          events={list.events}
          onClose={() => setEditing(null)}
          onSaved={(made) => {
            setEditing(null);
            load();
            if (made) setSecret({ ...made, fresh: true });
            else toast("Endpoint saved");
          }}
        />
      )}

      <Modal open={secret !== null} title="Signing secret" onClose={() => setSecret(null)} footer={<button type="button" className="d-btn primary" onClick={() => setSecret(null)}>Done</button>}>
        {secret && (
          <>
            <p className="fs-14">For <b className="text-dark text-break">{secret.url}</b>. Keep it on your server, for example as <code className="pv-inline">PENNYVAULT_WEBHOOK_SECRET</code>.</p>
            {secret.fresh && <div className="d-note warn mb-3"><i className="fa-regular fa-circle-info"></i> Events are signed with this secret from now on.</div>}
            <CopyCode code={secret.secret} />
          </>
        )}
      </Modal>

      {log && <DeliveryLog endpoint={log} onClose={() => { setLog(null); load(); }} />}
    </div>
  );
}

function EndpointForm({ endpoint, events, onClose, onSaved }: { endpoint: Endpoint | null; events: string[]; onClose: () => void; onSaved: (made?: { url: string; secret: string }) => void }) {
  const [url, setUrl] = useState(endpoint?.url ?? "");
  const [description, setDescription] = useState(endpoint?.description ?? "");
  const [all, setAll] = useState(!endpoint || endpoint.events.length === 0);
  const [picked, setPicked] = useState<string[]>(endpoint?.events ?? []);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  const save = async () => {
    if (!all && !picked.length) {
      setErrors({ events: "Pick at least one event, or send all events." });
      return;
    }
    setBusy(true);
    setErrors({});
    const body = { url: url.trim(), description: description.trim() || null, events: all ? [] : picked };
    try {
      if (endpoint) {
        await api(`/v1/merchant/webhooks/${endpoint.id}`, { method: "PATCH", body });
        onSaved();
      } else {
        const r = await api<{ endpoint: Endpoint; secret: string }>("/v1/merchant/webhooks", { body });
        onSaved({ url: r.endpoint.url, secret: r.secret });
      }
    } catch (e) {
      const err = e as ApiError;
      const fe = err.fieldErrors;
      if (Object.keys(fe).length) setErrors(fe);
      else await showError(err.message);
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      title={endpoint ? "Edit endpoint" : "Add a webhook endpoint"}
      onClose={onClose}
      width={560}
      footer={
        <>
          <button type="button" className="d-btn" onClick={onClose}>Cancel</button>
          <button type="button" className="d-btn primary" disabled={busy} onClick={() => void save()}>
            {busy ? <i className="fa-regular fa-spinner fa-spin"></i> : endpoint ? "Save" : "Add endpoint"}
          </button>
        </>
      }
    >
      <div className="d-field">
        <label htmlFor="wh-url">Endpoint address</label>
        <input id="wh-url" className={`d-input${errors.url ? " is-invalid" : ""}`} placeholder="https://yourshop.com/pennyvault/webhooks" value={url} onChange={(e) => setUrl(e.target.value)} autoFocus />
        {errors.url ? <div className="d-hint text-danger">{errors.url}</div> : <div className="d-hint">https only. While testing on your computer, http://localhost works too.</div>}
      </div>
      <div className="d-field">
        <label htmlFor="wh-desc">Description (optional)</label>
        <input id="wh-desc" className="d-input" placeholder="Order system" maxLength={200} value={description} onChange={(e) => setDescription(e.target.value)} />
      </div>
      <div className="d-field mb-0">
        <label>Events</label>
        <label className="d-flex align-items-center gap-2 fs-14 mb-2">
          <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> All events, including ones added later
        </label>
        {!all && (
          <div className="ps-1">
            {events.map((ev) => (
              <label key={ev} className="d-flex align-items-center gap-2 fs-14 mb-1">
                <input type="checkbox" checked={picked.includes(ev)} onChange={(e) => setPicked((p) => (e.target.checked ? [...p, ev] : p.filter((x) => x !== ev)))} />
                <code className="pv-inline">{ev}</code>
              </label>
            ))}
          </div>
        )}
        {errors.events && <div className="d-hint text-danger">{errors.events}</div>}
      </div>
    </Modal>
  );
}

function DeliveryLog({ endpoint, onClose }: { endpoint: Endpoint; onClose: () => void }) {
  const [rows, setRows] = useState<Delivery[] | null>(null);
  const [open, setOpen] = useState<Delivery | null>(null);
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let live = true;
    api<{ deliveries: Delivery[] }>(`/v1/merchant/webhooks/${endpoint.id}/deliveries`)
      .then((r) => live && setRows(r.deliveries))
      .catch((e: ApiError) => live && void showError(e.message));
    return () => {
      live = false;
    };
  }, [endpoint.id, tick]);

  const show = async (d: Delivery) => {
    try {
      setOpen((await api<{ delivery: Delivery }>(`/v1/merchant/webhooks/deliveries/${d.id}`)).delivery);
    } catch (e) {
      await showError((e as ApiError).message);
    }
  };

  const resend = async (d: Delivery) => {
    setBusy(true);
    try {
      const r = await api<{ delivery: Delivery }>(`/v1/merchant/webhooks/deliveries/${d.id}/redeliver`, { body: {} });
      setOpen(r.delivery);
      setTick((t) => t + 1);
    } catch (e) {
      await showError((e as ApiError).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open title="Delivery log" onClose={onClose} width={760} footer={<button type="button" className="d-btn" onClick={onClose}>Close</button>}>
      <p className="fs-13 text-break">{endpoint.url} · the last 50 events</p>
      {!rows ? (
        <p className="fs-14"><i className="fa-regular fa-spinner fa-spin id-color me-2"></i>Loading...</p>
      ) : !rows.length ? (
        <p className="fs-14">Nothing sent yet. Press &quot;Send test&quot; to try your endpoint.</p>
      ) : (
        <div className="d-table-wrap">
          <table className="d-table">
            <thead>
              <tr>
                <th>Time</th>
                <th>Event</th>
                <th>Status</th>
                <th>Answer</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((d) => {
                const [tone, label] = STATUS_BADGE[d.status];
                return (
                  <tr key={d.id} className={open?.id === d.id ? "table-active" : undefined}>
                    <td className="fs-13">{when(d.createdAt)}</td>
                    <td><code className="pv-inline">{d.event}</code></td>
                    <td>
                      <span className={`d-badge ${tone}`}>{label}</span>
                      <div className="fs-12">{d.attempts} {d.attempts === 1 ? "try" : "tries"}{d.nextAttemptAt ? ` · next ${when(d.nextAttemptAt)}` : ""}</div>
                    </td>
                    <td className="fs-13">{d.error ?? (d.responseCode ? `${d.responseCode} in ${d.durationMs} ms` : "-")}</td>
                    <td className="num">
                      <button type="button" className="d-btn sm" onClick={() => void show(d)}>View</button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {open && (
        <div className="mt-3">
          <div className="d-flex align-items-center justify-content-between gap-2 mb-2">
            <b className="text-dark">
              {open.event} · <code className="pv-inline">{open.eventId}</code>
            </b>
            <button type="button" className="d-btn sm" disabled={busy} onClick={() => void resend(open)}>
              <i className={`fa-regular ${busy ? "fa-spinner fa-spin" : "fa-rotate"}`}></i> Send again
            </button>
          </div>
          {open.error && <p className="fs-13 text-danger mb-2">{open.error}</p>}
          <pre className="fs-12 p-3 rounded-3 mb-0" style={{ background: "var(--d-bg)", maxHeight: 280, overflow: "auto" }}>{JSON.stringify(open.payload, null, 2)}</pre>
        </div>
      )}
    </Modal>
  );
}
