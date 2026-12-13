import type { Metadata } from "next";
import { Suspense } from "react";
import OnboardingWizard from "@/components/auth/onboarding-wizard";

export const metadata: Metadata = { title: "Get Started" };

export default function OnboardingPage() {
  return (
    <section className="pv-onb">
      <div className="container">
        {/* The wizard reads ?product=..., so it renders on the client behind a Suspense boundary */}
        <Suspense>
          <OnboardingWizard />
        </Suspense>
      </div>
    </section>
  );
}
