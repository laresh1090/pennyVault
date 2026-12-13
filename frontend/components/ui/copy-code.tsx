"use client";

import { useState } from "react";

/** The template's dark code block (.pv-code) with a working Copy button. */
export default function CopyCode({ code, className = "", wow = false }: { code: string; className?: string; wow?: boolean }) {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code.trim());
    } catch {
      // Older browsers / non-secure contexts
      const ta = document.createElement("textarea");
      ta.value = code.trim();
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className={`pv-code rounded-1${wow ? " wow fadeInUp" : ""} ${className}`.trim()}>
      <button type="button" className="btn-main btn-small pv-copy" onClick={copy}>
        {copied ? "Copied" : "Copy"}
      </button>
      <pre>{code}</pre>
    </div>
  );
}
