import type { Metadata } from "next";
import { Suspense } from "react";
import MockPay from "@/components/checkout/mock-pay";

/** Stands in for Paystack's payment page while the API runs with PAYSTACK_MOCK=true. */
export const instant = false;

export const metadata: Metadata = { title: "Test payment" };

export default function MockPayPage() {
  return (
    <Suspense fallback={null}>
      <MockPay />
    </Suspense>
  );
}
