import type { Metadata } from "next";
import { Suspense } from "react";
import { PortalPlanPage } from "@/components/portal/portal-views";

/** One of the buyer's plans: pay early, pay off, change card, receipts. Everything is fetched in the browser with the buyer's token: nothing to prerender. */
export const instant = false;

export const metadata: Metadata = { title: "Payment plan", referrer: "no-referrer" };

export default function Page() {
  return (
    <Suspense fallback={null}>
      <PortalPlanPage />
    </Suspense>
  );
}
