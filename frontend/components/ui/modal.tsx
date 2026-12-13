"use client";

import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";

/**
 * A dialog for small forms (same look as the country/currency picker): rendered into <body>,
 * closes on Esc or a click outside, locks page scroll and focuses the first field when it opens.
 */
export default function Modal({
  open,
  title,
  onClose,
  children,
  footer,
  width = 520,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
  width?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const focusTarget = ref.current?.querySelector<HTMLElement>("input, select, textarea, button:not(.pv-modal-close)");
    (focusTarget ?? ref.current)?.focus();
    return () => {
      document.body.style.overflow = prev;
    };
  }, [open]);

  if (!open) return null;
  return createPortal(
    <div className="pv-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={ref}
        className="pv-modal pv-modal-form"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        style={{ maxWidth: width }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            onClose();
          }
        }}
      >
        <div className="pv-modal-head">
          <h4>{title}</h4>
          <button type="button" className="pv-modal-close" aria-label="Close" onClick={onClose}>
            <i className="fa-regular fa-xmark"></i>
          </button>
        </div>
        <div className="pv-modal-body">{children}</div>
        {footer && <div className="pv-modal-foot">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}
