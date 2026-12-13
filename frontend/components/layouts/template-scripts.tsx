"use client";

import Script from "next/script";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";

/* Minimal typing for the bits of the template's jQuery we touch. */
type JQ = {
  (selector: string): {
    jarallax?: () => void;
    each: (fn: (this: HTMLElement) => void) => void;
  };
};
declare global {
  interface Window {
    jQuery?: JQ;
  }
}

/**
 * Loads the residem template's jQuery scripts in a guaranteed order:
 *   1. vendors.js     (jQuery, WOW, jarallax, other plugins)
 *   2. designesia.js  (template behaviour: sticky header, mobile menu, WOW, jarallax...)
 *
 * designesia.js edits the DOM (menu arrows, WOW's hidden styles, button hover text). If that
 * happens before React has hydrated those nodes, React throws a hydration error and rebuilds
 * them, losing jQuery's event handlers. "afterInteractive" is too early for streamed pages, so
 * vendors.js loads "lazyOnload" (after window load, in idle time, once hydration work is done).
 * Rendered at the end of SiteShell, so it never mounts before the header.
 *
 * pennyvault.js and pv-chat.js are NOT loaded: their behaviour (calculator, copy buttons,
 * onboarding wizard, sign-in, chat, contact form) is rebuilt as React components.
 */
export default function TemplateScripts() {
  const [vendorsReady, setVendorsReady] = useState(false);
  const [templateReady, setTemplateReady] = useState(false);

  return (
    <>
      <Script src="/js/vendors.js" strategy="lazyOnload" onReady={() => setVendorsReady(true)} />
      {vendorsReady && (
        <Script src="/js/designesia.js" strategy="afterInteractive" onReady={() => setTemplateReady(true)} />
      )}
      {templateReady && <TemplateRefresh />}
    </>
  );
}

/**
 * designesia.js only initialises the page it was loaded on. After a client-side
 * navigation (next/link) the new page's elements need the per-element plugins again.
 * WOW animations don't: the template starts WOW in "live" mode, so it picks up new
 * elements by itself.
 */
function TemplateRefresh() {
  const pathname = usePathname();
  const first = useRef(true);

  useEffect(() => {
    if (first.current) {
      first.current = false; // designesia.js just ran for this page
      return;
    }
    const $ = window.jQuery;
    if (!$) return;
    $(".jarallax").jarallax?.();
    $(".fx-slide").each(function () {
      if (!this.getAttribute("data-hover")) this.setAttribute("data-hover", this.textContent ?? "");
    });
  }, [pathname]);

  return null;
}
