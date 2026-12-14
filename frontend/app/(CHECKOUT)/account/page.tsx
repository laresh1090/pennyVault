import type { Metadata } from "next";
import { Suspense } from "react";
import { PortalHomePage } from "@/components/portal/portal-views";

/** The customer portal: the buyer's plans with every store (or one store's: ?store=<slug>). Everything is fetched in the browser with the buyer's token: nothing to prerender. */
export const instant = false;

export const metadata: Metadata = { title: "My payment plans", referrer: "no-referrer" };

export default function Page() {
  return (
    <Suspense fallback={null}>
      <PortalHomePage />
    </Suspense>
  );
}
