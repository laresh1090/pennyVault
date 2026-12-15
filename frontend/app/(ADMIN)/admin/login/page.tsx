import type { Metadata } from "next";
import AdminLogin from "@/components/admin/admin-login";

export const instant = false;

export const metadata: Metadata = { title: "Sign in" };

export default function Page() {
  return <AdminLogin />;
}
