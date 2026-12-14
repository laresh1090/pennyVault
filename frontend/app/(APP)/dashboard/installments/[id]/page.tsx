import type { Metadata } from "next";
import { PlanDetailView } from "@/components/dashboard/plan-views";

/** Fetched in the browser after the session check, so there is nothing to prerender. */
export const instant = false;

export const metadata: Metadata = { title: "Payment plan" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <PlanDetailView id={id} />;
}
