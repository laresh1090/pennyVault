/**
 * The one script tag merchants paste on their site. Kept in one place so the
 * marketing pages, docs and onboarding always show the same thing.
 */
/** Production loads pv.js from the CDN; development serves the local build (npm run build in widget/). */
export const WIDGET_SRC = process.env.NEXT_PUBLIC_WIDGET_SRC ?? (process.env.NODE_ENV === "development" ? "http://localhost:3000/v1/pv.js" : "https://js.pennyvault.com/v1/pv.js");

export function widgetSnippet(publicKey = "pk_live_xxxxxxxx"): string {
  return `<script src="${WIDGET_SRC}"\n        data-key="${publicKey}" async></script>`;
}
