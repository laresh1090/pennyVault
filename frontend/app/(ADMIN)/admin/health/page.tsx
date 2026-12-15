import type { Metadata } from "next";
import { Suspense } from "react";
import { HealthPage } from "@/components/admin/admin-pages";

export const instant = false;

export const metadata: Metadata = { title: "System health" };

export default function Page() {
  return (
    <Suspense fallback={null}>
      <HealthPage />
    </Suspense>
  );
}
