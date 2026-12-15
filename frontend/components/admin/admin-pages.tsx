"use client";

import { useSearchParams } from "next/navigation";
import { AuditView, MerchantsList, PaymentsView } from "./admin-views";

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
