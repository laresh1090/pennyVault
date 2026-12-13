import type { Metadata } from "next";
import { Suspense } from "react";
import AuthCardPage from "@/components/auth/auth-card-page";
import ResetPasswordForm from "@/components/auth/reset-password-form";

export const metadata: Metadata = { title: "Choose a New Password" };

export default function ResetPasswordPage() {
  return (
    <AuthCardPage eyebrow="Account" title="Choose a new" highlight="password" lead="Pick a password you don't use anywhere else. You'll be signed out of every other device.">
      <Suspense>
        <ResetPasswordForm />
      </Suspense>
    </AuthCardPage>
  );
}
