import type { Metadata } from "next";
import { Suspense } from "react";
import { PortalProfilePage } from "@/components/portal/portal-views";

/** The buyer's details and reminder settings. Everything is fetched in the browser with the buyer's token: nothing to prerender. */
export const instant = false;

export const metadata: Metadata = { title: "Profile", referrer: "no-referrer" };

export default function Page() {
  return (
    <Suspense fallback={null}>
      <PortalProfilePage />
    </Suspense>
  );
}
