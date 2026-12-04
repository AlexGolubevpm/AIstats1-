"use client";
import { useState } from "react";

/** Copies a contact to the clipboard and says so for a moment. */
export function Copy({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  const copy = async (e: React.MouseEvent) => {
    e.preventDefault(); e.stopPropagation();
    try { await navigator.clipboard.writeText(text); setDone(true); setTimeout(() => setDone(false), 1600); } catch { /* no clipboard: the link itself still works */ }
  };
  return <button type="button" className={`lp-copy${done ? " is-done" : ""}`} onClick={copy} aria-label={`${label} ${text}`}>{done ? "Copied" : label}</button>;
}
