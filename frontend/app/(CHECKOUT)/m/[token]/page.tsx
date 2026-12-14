import type { Metadata } from "next";
import { Suspense } from "react";
import { PortalLinkPage } from "@/components/portal/portal-views";

/** The sign-in link from emails (7 days): signs the buyer in and opens the plan. Everything is fetched in the browser with the buyer's token: nothing to prerender. */
export const instant = false;

export const metadata: Metadata = { title: "Signing in", referrer: "no-referrer" };

export default function Page() {
  return (
    <Suspense fallback={null}>
      <PortalLinkPage />
    </Suspense>
  );
}
