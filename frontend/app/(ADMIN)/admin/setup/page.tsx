import type { Metadata } from "next";
import { Suspense } from "react";
import { SetupPage } from "@/components/admin/admin-pages";

export const instant = false;

export const metadata: Metadata = { title: "Set up your account" };

export default function Page() {
  return (
    <Suspense fallback={null}>
      <SetupPage />
    </Suspense>
  );
}
