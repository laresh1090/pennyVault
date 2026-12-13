import type { Metadata } from "next";
import { CatalogView } from "@/components/dashboard/catalog-view";

/** Rendered after the session check in the dashboard shell, so there is nothing to prerender (see ../../layout.tsx). */
export const instant = false;

export const metadata: Metadata = { title: "Products" };

export default function ProductsPage() {
  return <CatalogView />;
}
