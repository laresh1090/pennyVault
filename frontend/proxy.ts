import { NextResponse, type NextRequest } from "next/server";

const API_ORIGIN = process.env.API_ORIGIN ?? "http://localhost:4000";

/**
 * Runs before matching pages render.
 *
 * Dashboard and admin: optimistic auth check, no session cookie -> go to sign in. The API still
 * checks the session on every request; this only saves a flash of the page. pv_m is the merchant
 * session cookie and pv_a the staff one, both set by the API (backend src/lib/sessions.ts).
 *
 * Checkout: only the store's own websites may show it inside a frame (the widget overlay). We
 * ask the API which websites those are and send them as `frame-ancestors`, so another site
 * can't embed a store's checkout in its own page.
 */
export async function proxy(request: NextRequest) {
  const path = request.nextUrl.pathname;

  if (path.startsWith("/checkout/")) return checkoutFraming(request, path.split("/")[2] ?? "");

  if (path.startsWith("/admin")) {
    if (path === "/admin/login" || path === "/admin/setup" || request.cookies.has("pv_a")) return NextResponse.next();
    return NextResponse.redirect(new URL("/admin/login", request.url));
  }

  if (!request.cookies.has("pv_m")) {
    return NextResponse.redirect(new URL("/login", request.url));
  }
  return NextResponse.next();
}

async function checkoutFraming(request: NextRequest, sessionId: string) {
  let ancestors: string[] = [];
  if (/^[a-z0-9]{10,40}$/i.test(sessionId)) {
    try {
      const res = await fetch(`${API_ORIGIN}/v1/checkout/sessions/${sessionId}/frame`, { signal: AbortSignal.timeout(2000), cache: "no-store" });
      if (res.ok) ancestors = ((await res.json()) as { frameAncestors?: string[] }).frameAncestors ?? [];
    } catch {
      // API unreachable: the page can't load the checkout anyway; allow only our own site
    }
  }
  const response = NextResponse.next();
  response.headers.set("Content-Security-Policy", `frame-ancestors 'self' ${ancestors.join(" ")}`.trim());
  return response;
}

export const config = {
  matcher: ["/dashboard/:path*", "/admin/:path*", "/checkout/:path*"],
};
