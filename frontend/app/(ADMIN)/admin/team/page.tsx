import type { Metadata } from "next";
import { TeamView } from "@/components/admin/admin-people";

export const instant = false;

export const metadata: Metadata = { title: "Admin team" };

export default function Page() {
  return <TeamView />;
}
