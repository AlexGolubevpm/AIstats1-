"use client";
import { Arrow } from "./icons";
import { ask, type Pick } from "./pick";

/** «Request rates» under a format or a site: scrolls to the request form with that format, niche or site already chosen. */
export function Ask({ pick, children = "Request rates" }: { pick: Pick; children?: React.ReactNode }) {
  return <button type="button" className="lp-ask" onClick={() => ask(pick)}>{children}<Arrow /></button>;
}
