import type { Metadata } from "next";

export const metadata: Metadata = { robots: { index: false, follow: false } };

/** Buyer-facing checkout: no site header or dashboard frame. Opened by the widget in an overlay or a new tab. */
export default function CheckoutLayout({ children }: { children: React.ReactNode }) {
  return <div className="pv-checkout-root">{children}</div>;
}
