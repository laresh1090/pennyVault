import type { Metadata } from "next";
import { WebhooksView } from "@/components/admin/admin-platform";

export const instant = false;

export const metadata: Metadata = { title: "Webhooks" };

export default function Page() {
  return <WebhooksView />;
}
