"use client";

import { useSearchParams } from "next/navigation";
import { AuditView, MerchantsList, PaymentsView } from "./admin-views";
import { AdminSetup, UsersView } from "./admin-people";
import { HealthView, SettlementDetailView } from "./admin-ops";

/* Pages whose filters come from the address (?status=, ?merchantId=). Each needs a Suspense boundary. */

export function MerchantsPage() {
  const status = useSearchParams().get("status") ?? undefined;
  return <MerchantsList key={status ?? "default"} initialStatus={status} />;
}

export function PaymentsPage() {
  const merchantId = useSearchParams().get("merchantId") ?? undefined;
  return <PaymentsView key={merchantId ?? "all"} merchantId={merchantId} />;
}

export function AuditPage() {
  const merchantId = useSearchParams().get("merchantId") ?? undefined;
  return <AuditView key={merchantId ?? "all"} merchantId={merchantId} />;
}

export function UsersPage() {
  const p = useSearchParams();
  const tab = p.get("tab") ?? undefined;
  const merchantId = p.get("merchantId") ?? undefined;
  return <UsersView key={`${tab}-${merchantId}`} tab={tab} merchantId={merchantId} />;
}

export function HealthPage() {
  const tab = useSearchParams().get("tab") ?? undefined;
  return <HealthView key={tab ?? "jobs"} initialTab={tab} />;
}

export function SettlementDetailPage({ merchantId }: { merchantId: string }) {
  const mode = useSearchParams().get("mode") ?? undefined;
  return <SettlementDetailView key={mode ?? "live"} merchantId={merchantId} initialMode={mode} />;
}

export function SetupPage() {
  return <AdminSetup token={useSearchParams().get("token") ?? ""} />;
}
