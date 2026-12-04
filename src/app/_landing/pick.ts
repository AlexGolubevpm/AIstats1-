// «Request rates» on a format, a niche or a site: the request form at the bottom of the landing picks it up
// (a window event — the cards and the form live in different parts of the page) and the page scrolls to it.
export interface Pick { format?: string; niche?: string; site?: string }
export const PICK_EVENT = "lp:pick";

export function ask(p: Pick) {
  window.dispatchEvent(new CustomEvent<Pick>(PICK_EVENT, { detail: p }));
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  document.getElementById("contact")?.scrollIntoView({ behavior: calm ? "auto" : "smooth", block: "start" });
}
