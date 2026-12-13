"use client";

import Swal from "sweetalert2";

/**
 * SweetAlert2 dialogs in the PennyVault style (see .pv-swal in globals.css).
 *
 * showFieldErrors() lists what's wrong with a form. Each item is a button: clicking it closes the
 * dialog, scrolls to that field, focuses it and flashes it, so people land exactly where the fix is.
 * Fields are found by [data-field="key"] (a .d-field wrapper) and then by [name="key"].
 */

export interface FieldIssue {
  field: string;
  label: string;
  message: string;
}

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);

const FOCUSABLE = "input:not([type=hidden]):not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled])";

/** Scroll to a field, focus its first (preferably invalid) control and flash it. */
export function focusField(field: string): boolean {
  const box =
    document.querySelector<HTMLElement>(`[data-field="${CSS.escape(field)}"]`) ??
    document.querySelector<HTMLElement>(`[name="${CSS.escape(field)}"]`);
  if (!box) return false;
  const bad = box.querySelector<HTMLElement>(".is-invalid");
  const control =
    (box.matches(FOCUSABLE) ? box : null) ??
    (bad && (bad.matches(FOCUSABLE) ? bad : bad.querySelector<HTMLElement>(FOCUSABLE))) ??
    box.querySelector<HTMLElement>(FOCUSABLE);

  box.scrollIntoView({ behavior: "smooth", block: "center" });
  control?.focus({ preventScroll: true });
  box.classList.remove("pv-flash");
  // restart the animation if the same field is flashed twice in a row
  void box.offsetWidth;
  box.classList.add("pv-flash");
  window.setTimeout(() => box.classList.remove("pv-flash"), 1800);
  return true;
}

/** SweetAlert hides the page from screen readers while open; don't leave focus on a hidden button. */
const blurActive = () => (document.activeElement as HTMLElement | null)?.blur?.();

const base = {
  buttonsStyling: false,
  showCloseButton: true,
  returnFocus: false,
  customClass: {
    popup: "pv-swal",
    title: "pv-swal-title",
    htmlContainer: "pv-swal-body",
    confirmButton: "btn-main",
    cancelButton: "btn-main btn-outline",
    actions: "pv-swal-actions",
    closeButton: "pv-swal-close",
  },
} as const;

/** "Please check these fields" with one clickable row per problem. Resolves after focusing the chosen field. */
export async function showFieldErrors(issues: FieldIssue[], title?: string): Promise<void> {
  if (!issues.length) return;
  let target = 0;
  const one = issues.length === 1;
  const html =
    `<p class="pv-swal-lead">${one ? "Click the item below to go straight to it." : "Click an item to go straight to it."}</p>` +
    `<ul class="pv-swal-list">${issues
      .map(
        (i, n) =>
          `<li><button type="button" data-i="${n}"><i class="fa-regular fa-circle-exclamation"></i>` +
          `<span><b>${esc(i.label)}</b>${esc(i.message)}</span><i class="fa-regular fa-arrow-right pv-swal-go"></i></button></li>`,
      )
      .join("")}</ul>`;

  blurActive();

  const res = await Swal.fire({
    ...base,
    icon: "warning",
    iconColor: "#E8B04B",
    title: title ?? (one ? "One thing to fix" : `${issues.length} things to fix`),
    html,
    confirmButtonText: one ? "Take me there" : "Go to the first one",
    didOpen: (popup) => {
      popup.querySelectorAll<HTMLButtonElement>("[data-i]").forEach((b) =>
        b.addEventListener("click", () => {
          target = Number(b.dataset.i);
          Swal.clickConfirm();
        }),
      );
    },
  });
  if (res.isConfirmed) focusField(issues[target].field);
}

/** A plain error message (server down, wrong password...). */
export function showError(message: string, title = "Something went wrong") {
  blurActive();
  return Swal.fire({ ...base, icon: "error", iconColor: "#D64545", title, text: message, confirmButtonText: "OK" });
}

/** Information, no decision needed. */
export function showInfo(message: string, title: string) {
  blurActive();
  return Swal.fire({ ...base, icon: "info", iconColor: "#0E8F62", title, text: message, confirmButtonText: "OK" });
}

/** A short success note. */
export function showSuccess(message: string, title = "Done") {
  blurActive();
  return Swal.fire({ ...base, icon: "success", iconColor: "#0E8F62", title, text: message, confirmButtonText: "OK" });
}

/** Yes / no question; resolves true when confirmed. */
export async function confirmAction(title: string, text: string, confirmText = "Continue"): Promise<boolean> {
  blurActive();
  const r = await Swal.fire({ ...base, icon: "question", iconColor: "#0E8F62", title, text, showCancelButton: true, confirmButtonText: confirmText, cancelButtonText: "Cancel", reverseButtons: true });
  return r.isConfirmed;
}
