import type { Metadata } from "next";
import { SettingsView } from "@/components/admin/admin-platform";

export const instant = false;

export const metadata: Metadata = { title: "Settings" };

export default function Page() {
  return <SettingsView />;
}
