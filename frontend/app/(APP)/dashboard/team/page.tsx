import type { Metadata } from "next";
import { TeamView } from "@/components/dashboard/views";

/** Rendered after the session check in the dashboard shell, so there is nothing to prerender (see ../../layout.tsx). */
export const instant = false;

export const metadata: Metadata = { title: "Team" };

export default function Page() {
  return <TeamView />;
}
