import type { Metadata } from "next";
import { ReconciliationView } from "@/components/admin/admin-views";

export const instant = false;

export const metadata: Metadata = { title: "Reconciliation" };

export default function Page() {
  return <ReconciliationView />;
}
