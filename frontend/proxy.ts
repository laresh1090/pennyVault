import { NextResponse, type NextRequest } from "next/server";

/**
 * Optimistic auth check before signed-in pages render: no session cookie -> go to sign in.
 * The API still checks the session on every request; this only saves a flash of the page.
 * pv_m is the merchant session cookie set by the API (see backend src/lib/sessions.ts).
 */
export function proxy(request: NextRequest) {
  if (!request.cookies.has("pv_m")) {
    return NextResponse.redirect(new URL("/login", request.url));
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/dashboard/:path*"],
};
