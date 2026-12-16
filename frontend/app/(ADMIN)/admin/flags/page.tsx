import type { Metadata } from "next";
import { FlagsView } from "@/components/admin/admin-platform";

export const instant = false;

export const metadata: Metadata = { title: "Feature flags" };

export default function Page() {
  return <FlagsView />;
}
