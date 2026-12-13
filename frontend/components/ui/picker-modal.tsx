"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

export interface PickerItem {
  value: string;
  label: string;
  /** small grey text on the right, e.g. a currency code */
  meta?: string;
  /** shown before the label, e.g. a flag emoji */
  prefix?: string;
  /** extra words to match when searching */
  keywords?: string;
}

/**
 * A searchable list in a modal, for long lists like every country or currency.
 * Type to filter, arrow keys to move, Enter to pick, Esc to close.
 * Rendered into <body> so transformed/animated parents can't clip it.
 */
export default function PickerModal({
  open,
  title,
  items,
  value,
  onPick,
  onClose,
  searchPlaceholder = "Search",
}: {
  open: boolean;
  title: string;
  items: PickerItem[];
  value: string;
  onPick: (value: string) => void;
  onClose: () => void;
  searchPlaceholder?: string;
}) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    const starts: PickerItem[] = [];
    const contains: PickerItem[] = [];
    for (const it of items) {
      const hay = `${it.label} ${it.meta ?? ""} ${it.value} ${it.keywords ?? ""}`.toLowerCase();
      if (it.label.toLowerCase().startsWith(q) || it.value.toLowerCase() === q || it.meta?.toLowerCase() === q) starts.push(it);
      else if (hay.includes(q)) contains.push(it);
    }
    return [...starts, ...contains];
  }, [items, query]);

  // Lock page scroll while open
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, [open]);

  // Bring the highlighted row into view as it moves
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-idx="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  if (!open) return null;

  const close = () => {
    setQuery("");
    setActive(0);
    onClose();
  };
  const pick = (v: string) => {
    onPick(v);
    close();
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") close();
    else if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => Math.min(a + 1, results.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (results[active]) pick(results[active].value);
    }
  };

  return createPortal(
    <div className="pv-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="pv-modal" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} onKeyDown={onKey}>
        <div className="pv-modal-head">
          <h4>{title}</h4>
          <button type="button" className="pv-modal-close" aria-label="Close" onClick={close}>
            <i className="fa-regular fa-xmark"></i>
          </button>
        </div>
        <div className="pv-modal-search">
          <i className="fa-regular fa-magnifying-glass"></i>
          <input
            autoFocus
            type="search"
            placeholder={searchPlaceholder}
            aria-label={searchPlaceholder}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
          />
        </div>
        <ul className="pv-modal-list" ref={listRef} role="listbox" aria-label={title}>
          {results.map((it, i) => (
            <li key={it.value}>
              <button
                type="button"
                data-idx={i}
                role="option"
                aria-selected={it.value === value}
                className={[it.value === value && "selected", i === active && "active"].filter(Boolean).join(" ") || undefined}
                onMouseEnter={() => setActive(i)}
                onClick={() => pick(it.value)}
              >
                {it.prefix && <span className="pv-modal-prefix">{it.prefix}</span>}
                <span className="pv-modal-label">{it.label}</span>
                {it.meta && <span className="pv-modal-meta">{it.meta}</span>}
                {it.value === value && <i className="fa-regular fa-check pv-modal-tick"></i>}
              </button>
            </li>
          ))}
          {!results.length && <li className="pv-modal-none">Nothing matches &ldquo;{query}&rdquo;</li>}
        </ul>
      </div>
    </div>,
    document.body,
  );
}
