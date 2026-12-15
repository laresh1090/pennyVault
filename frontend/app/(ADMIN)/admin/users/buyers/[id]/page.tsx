import type { Metadata } from "next";
import { BuyerDetailView } from "@/components/admin/admin-people";

export const instant = false;

export const metadata: Metadata = { title: "Buyer" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <BuyerDetailView id={id} />;
}
