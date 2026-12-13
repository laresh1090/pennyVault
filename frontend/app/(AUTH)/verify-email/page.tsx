import type { Metadata } from "next";
import { Suspense } from "react";
import AuthCardPage from "@/components/auth/auth-card-page";
import VerifyEmail from "@/components/auth/verify-email";

export const metadata: Metadata = { title: "Confirm Email" };

export default function VerifyEmailPage() {
  return (
    <AuthCardPage eyebrow="Account" title="Confirm your" highlight="email" lead="One click and your PennyVault account is fully set up.">
      <Suspense>
        <VerifyEmail />
      </Suspense>
    </AuthCardPage>
  );
}
