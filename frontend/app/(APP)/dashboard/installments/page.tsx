import type { Metadata } from "next";
import { Suspense } from "react";
import { InstallmentsView } from "@/components/dashboard/plan-views";

/** Rendered after the session check in the dashboard shell, so there is nothing to prerender (see ../../layout.tsx). */
export const instant = false;

export const metadata: Metadata = { title: "Installments" };

/** Filters live in the address (?status=&q=&page=), read with useSearchParams: hence the Suspense boundary. */
export default function Page() {
  return (
    <Suspense fallback={null}>
      <InstallmentsView />
    </Suspense>
  );
}
