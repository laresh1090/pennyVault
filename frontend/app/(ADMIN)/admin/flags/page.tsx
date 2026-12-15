import type { Metadata } from "next";
import { FlagsView } from "@/components/admin/admin-views";

export const instant = false;

export const metadata: Metadata = { title: "Feature flags" };

export default function Page() {
  return <FlagsView />;
}
