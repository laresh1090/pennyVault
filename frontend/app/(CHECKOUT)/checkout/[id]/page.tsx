import type { Metadata } from "next";
import { Suspense } from "react";
import CheckoutView from "@/components/checkout/checkout-view";

/** Each checkout is fetched in the browser by its id, so there is nothing to prerender. */
export const instant = false;

export const metadata: Metadata = { title: "Checkout" };

export default function CheckoutPage() {
  return (
    <Suspense fallback={null}>
      <CheckoutView />
    </Suspense>
  );
}
