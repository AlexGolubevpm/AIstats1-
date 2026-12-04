"use client";
// The landing's motion, in one place and without a library: elements with [data-reveal] fade up when they
// scroll into view, cards with [data-spot] light up under the cursor, the nav turns to glass once the page
// moves. Under prefers-reduced-motion the CSS shows everything at once and this only tracks the nav.
import { useEffect } from "react";

export function Motion() {
  useEffect(() => {
    const root = document.querySelector<HTMLElement>(".lp");
    if (!root) return;
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) if (e.isIntersecting) { e.target.classList.add("is-in"); io.unobserve(e.target); }
    }, { rootMargin: "0px 0px -8% 0px", threshold: 0.08 });
    const watch = () => root.querySelectorAll("[data-reveal]:not(.is-in)").forEach((el) => io.observe(el));
    watch();
    // lists re-render (filters): pick up what they add
    const mo = new MutationObserver(watch);
    mo.observe(root, { childList: true, subtree: true });
    const nav = root.querySelector(".lp-nav");
    const onScroll = () => nav?.classList.toggle("is-scrolled", window.scrollY > 24);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    const onMove = (e: PointerEvent) => {
      const card = (e.target as HTMLElement).closest<HTMLElement>("[data-spot]");
      if (!card) return;
      const r = card.getBoundingClientRect();
      card.style.setProperty("--mx", `${e.clientX - r.left}px`);
      card.style.setProperty("--my", `${e.clientY - r.top}px`);
    };
    root.addEventListener("pointermove", onMove, { passive: true });
    return () => { io.disconnect(); mo.disconnect(); window.removeEventListener("scroll", onScroll); root.removeEventListener("pointermove", onMove); };
  }, []);
  return null;
}
