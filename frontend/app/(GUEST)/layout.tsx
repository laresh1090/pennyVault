import SiteShell from "@/components/layouts/site-shell";

/** Public marketing pages: header, footer and chat widget come from here. */
export default function GuestLayout({ children }: { children: React.ReactNode }) {
  return <SiteShell>{children}</SiteShell>;
}
