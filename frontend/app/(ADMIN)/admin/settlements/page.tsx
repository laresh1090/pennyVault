import type { Metadata } from "next";
import { SettlementsView } from "@/components/admin/admin-ops";

export const instant = false;

export const metadata: Metadata = { title: "Settlements" };

export default function Page() {
  return <SettlementsView />;
}
