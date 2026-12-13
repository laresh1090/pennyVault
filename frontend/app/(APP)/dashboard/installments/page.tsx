import type { Metadata } from "next";
import { InstallmentsView } from "@/components/dashboard/views";

/** Rendered after the session check in the dashboard shell, so there is nothing to prerender (see ../../layout.tsx). */
export const instant = false;

export const metadata: Metadata = { title: "Installments" };

export default function Page() {
  return <InstallmentsView />;
}
