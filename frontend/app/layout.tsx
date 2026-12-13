/* Template CSS is intentionally served from /public via <link> (see below). */
/* eslint-disable @next/next/no-css-tags */
import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: {
    default: "PennyVault - Financial Intelligence for Growing Businesses",
    template: "PennyVault - %s",
  },
  description:
    "PennyVault - installments, affiliate programs and weekly profit and loss tracking for growing businesses, in one account.",
  authors: [{ name: "Harlero Systems" }],
  icons: { icon: "/images/pv-icon.svg" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" data-scroll-behavior="smooth">
      <head>
        {/*
          Template CSS, served as-is from /public/css in the same order as the residem pages.
          Fonts and icon fonts are @imported inside style.css with relative url()s, which is
          why these stay as plain <link>s instead of being bundled.
          Paths MUST start with "/" or they break on nested routes like /dashboard/settings.
        */}
        <link href="/css/bootstrap.min.css" rel="stylesheet" type="text/css" id="bootstrap" />
        <link href="/css/plugins.css" rel="stylesheet" type="text/css" />
        <link href="/css/style.css" rel="stylesheet" type="text/css" />
        <link href="/fonts/fontawesome-pro/css/all.min.css" rel="stylesheet" type="text/css" />
        <link href="/css/coloring.css" rel="stylesheet" type="text/css" />
        <link id="colors" href="/css/colors/scheme-01.css" rel="stylesheet" type="text/css" />
        <link href="/css/pennyvault.css" rel="stylesheet" type="text/css" />
        {/* Form fields (.d-field / .d-input) used by onboarding and contact; the rest is scoped to .pv-dash */}
        <link href="/css/pv-dashboard.css" rel="stylesheet" type="text/css" />
      </head>
      <body className="pv-site">
        {children}
      </body>
    </html>
  );
}
