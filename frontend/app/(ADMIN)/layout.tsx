import type { Metadata } from "next";
import AdminShell from "@/components/admin/admin-shell";

/** Staff pages check the session in the browser (proxy.ts redirects requests without one), so there is nothing to prerender. */
export const instant = false;

export const metadata: Metadata = { title: { default: "Staff console", template: "%s · PennyVault staff" }, robots: { index: false, follow: false } };

/** PennyVault's own staff console (residem/admin.html). On its own subdomain in production. */
export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return <AdminShell>{children}</AdminShell>;
}
