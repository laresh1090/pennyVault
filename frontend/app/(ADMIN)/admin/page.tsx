import type { Metadata } from "next";
import { AdminOverview } from "@/components/admin/admin-views";

export const instant = false;

export const metadata: Metadata = { title: "Overview" };

export default function Page() {
  return <AdminOverview />;
}
