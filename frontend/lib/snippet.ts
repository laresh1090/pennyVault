/**
 * The one script tag merchants paste on their site. Kept in one place so the
 * marketing pages, docs and onboarding always show the same thing.
 */
export const WIDGET_SRC = "https://js.pennyvault.com/v1/pv.js";

export function widgetSnippet(publicKey = "pk_live_xxxxxxxx"): string {
  return `<script src="${WIDGET_SRC}"\n        data-key="${publicKey}" async></script>`;
}
