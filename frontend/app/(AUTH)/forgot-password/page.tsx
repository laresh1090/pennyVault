import type { Metadata } from "next";
import AuthCardPage from "@/components/auth/auth-card-page";
import ForgotPasswordForm from "@/components/auth/forgot-password-form";

export const metadata: Metadata = { title: "Reset Password" };

export default function ForgotPasswordPage() {
  return (
    <AuthCardPage eyebrow="Account" title="Forgot your" highlight="password?" lead="Enter your work email and we'll send you a link to choose a new one.">
      <ForgotPasswordForm />
    </AuthCardPage>
  );
}
