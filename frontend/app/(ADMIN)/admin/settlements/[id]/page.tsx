import type { Metadata } from "next";
import { Suspense } from "react";
import { SettlementDetailPage } from "@/components/admin/admin-pages";

export const instant = false;

export const metadata: Metadata = { title: "Settlements" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <Suspense fallback={null}>
      <SettlementDetailPage merchantId={id} />
    </Suspense>
  );
}
