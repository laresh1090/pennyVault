"use client";

import { createContext, useContext } from "react";
import type { Me, Merchant, ProductKey } from "@/lib/api";

/** what the overview shows: the summary, or one product's numbers (tabs live in the top bar) */
export type OverviewTab = "overview" | ProductKey;

export interface DashboardCtx {
  me: Me;
  /** replace the merchant after a save */
  setMerchant: (m: Merchant) => void;
  /** load the session again (after submitting for review...) */
  reloadMe: () => Promise<void>;
  /** small message in the bottom-right corner (residem .d-toast) */
  toast: (msg: string) => void;
  /** turn on another product, then continue its setup in the onboarding wizard */
  enableProduct: (key: ProductKey) => Promise<void>;
  /** format minor units (kobo, cents) in the merchant's currency */
  money: (minor: number | string) => string;
  overviewTab: OverviewTab;
  setOverviewTab: (t: OverviewTab) => void;
  /** sidebar numbers (installments) */
  badges: Badges;
  /** load the sidebar numbers again after a change (a plan cancelled...) */
  refreshBadges: () => void;
}

export interface Badges {
  activePlans: number;
  needsReview: number;
}

export const DashboardContext = createContext<DashboardCtx | null>(null);

export function useDashboard(): DashboardCtx {
  const ctx = useContext(DashboardContext);
  if (!ctx) throw new Error("useDashboard must be used inside the dashboard shell");
  return ctx;
}

export const PRODUCT_META: Record<ProductKey, { name: string; icon: string; href: string; blurb: string }> = {
  installments: { name: "Installments", icon: "fa-calendar-check", href: "/dashboard/installments", blurb: "Customers pay over 2 to 12 months." },
  affiliates: { name: "Affiliates", icon: "fa-user-group", href: "/dashboard/affiliates", blurb: "Sign up, track and pay affiliates." },
  harjota: { name: "Harjota", icon: "fa-chart-line", href: "/dashboard/harjota", blurb: "Weekly profit and loss across every outlet." },
};
export const PRODUCT_KEYS = Object.keys(PRODUCT_META) as ProductKey[];
