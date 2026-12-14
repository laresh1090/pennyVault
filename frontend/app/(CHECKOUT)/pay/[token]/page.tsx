import type { Metadata } from "next";
import { Suspense } from "react";
import PayView from "@/components/checkout/pay-view";

/** The pay link from reminder emails. Fetched in the browser by its token: nothing to prerender. */
export const instant = false;

export const metadata: Metadata = { title: "Make a payment", referrer: "no-referrer" };

export default function PayPage() {
  return (
    <Suspense fallback={null}>
      <PayView />
    </Suspense>
  );
}
