import type { Metadata } from "next";
import { Suspense } from "react";
import { AuditPage } from "@/components/admin/admin-pages";

export const instant = false;

export const metadata: Metadata = { title: "Audit log" };

export default function Page() {
  return (
    <Suspense fallback={null}>
      <AuditPage />
    </Suspense>
  );
}
