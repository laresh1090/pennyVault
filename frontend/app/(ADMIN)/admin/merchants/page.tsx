import type { Metadata } from "next";
import { Suspense } from "react";
import { MerchantsPage } from "@/components/admin/admin-pages";

export const instant = false;

export const metadata: Metadata = { title: "Merchants" };

export default function Page() {
  return (
    <Suspense fallback={null}>
      <MerchantsPage />
    </Suspense>
  );
}
