import SiteShell from "@/components/layouts/site-shell";

/** Sign in, onboarding and account-recovery pages use the same public-site frame. */
export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return <SiteShell>{children}</SiteShell>;
}
