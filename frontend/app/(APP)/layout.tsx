import type { Metadata } from "next";
import DashboardShell from "@/components/dashboard/dashboard-shell";

/**
 * Signed-in pages read the session in the browser (and proxy.ts redirects requests without one), so
 * Next can't prerender an instant shell for them. Opt the area out of instant-navigation validation,
 * as the Cache Components authentication guide recommends.
 */
export const instant = false;

export const metadata: Metadata = { robots: { index: false, follow: false } };

/** Signed-in area: the merchant dashboard frame from residem/app.html (sidebar, top bar, sandbox banner). */
export default function AppLayout({ children }: { children: React.ReactNode }) {
  return <DashboardShell>{children}</DashboardShell>;
}
