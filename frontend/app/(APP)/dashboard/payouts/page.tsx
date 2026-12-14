import type { Metadata } from "next";
import { Suspense } from "react";
import { PayoutsView } from "@/components/dashboard/plan-views";

/** Rendered after the session check in the dashboard shell, so there is nothing to prerender (see ../../layout.tsx). */
export const instant = false;

export const metadata: Metadata = { title: "Payouts" };

/** Filters live in the address (?status=&q=&page=), read with useSearchParams: hence the Suspense boundary. */
export default function Page() {
  return (
    <Suspense fallback={null}>
      <PayoutsView />
    </Suspense>
  );
}
