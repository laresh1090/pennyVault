import type { Metadata } from "next";
import { MerchantDetailView } from "@/components/admin/admin-views";

export const instant = false;

export const metadata: Metadata = { title: "Merchant" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <MerchantDetailView id={id} />;
}
