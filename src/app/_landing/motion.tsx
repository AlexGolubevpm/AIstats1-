"use client";
// The landing's motion, in one place and without a library:
//  - elements with [data-reveal] fade up when they scroll into view;
//  - cards with [data-spot] light up under the cursor, the aurora leans after it;
//  - the nav turns to glass once the page moves, marks the section on screen, and a hairline shows how far the page is read;
//  - the phone menu closes when a link in it is chosen.
// Under prefers-reduced-motion the CSS shows everything at once; this then only tracks the nav.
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
    const links = [...root.querySelectorAll<HTMLAnchorElement>(".lp-links a[href^='#']")];
    const sections = links.map((a) => document.getElementById(a.hash.slice(1))).filter((x): x is HTMLElement => !!x);
    let tick = 0;
    const onScroll = () => {
      cancelAnimationFrame(tick);
      tick = requestAnimationFrame(() => {
        nav?.classList.toggle("is-scrolled", window.scrollY > 24);
        const max = document.documentElement.scrollHeight - window.innerHeight;
        root.style.setProperty("--p", max > 0 ? String(Math.min(1, window.scrollY / max)) : "0");
        // the section whose top has passed the upper third of the screen
        const line = window.innerHeight * 0.34;
        let current: HTMLElement | null = null;
        for (const s of sections) if (s.getBoundingClientRect().top <= line) current = s;
        for (const a of links) a.classList.toggle("is-active", !!current && a.hash === `#${current.id}`);
      });
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll, { passive: true });

    const aurora = root.querySelector<HTMLElement>(".lp-aurora");
    const onMove = (e: PointerEvent) => {
      const card = (e.target as HTMLElement).closest<HTMLElement>("[data-spot]");
      if (card) {
        const r = card.getBoundingClientRect();
        card.style.setProperty("--mx", `${e.clientX - r.left}px`);
        card.style.setProperty("--my", `${e.clientY - r.top}px`);
      }
      if (aurora && e.pointerType === "mouse" && window.scrollY < 900) {
        aurora.style.setProperty("--px", ((e.clientX / window.innerWidth) * 2 - 1).toFixed(3));
        aurora.style.setProperty("--py", ((e.clientY / window.innerHeight) * 2 - 1).toFixed(3));
      }
    };
    root.addEventListener("pointermove", onMove, { passive: true });

    const menu = root.querySelector<HTMLDetailsElement>(".lp-menu");
    const onClick = (e: MouseEvent) => {
      if (!menu?.open) return;
      const t = e.target as HTMLElement;
      if (t.closest(".lp-sheet a") || !t.closest(".lp-menu")) menu.open = false;
    };
    document.addEventListener("click", onClick);
    return () => {
      io.disconnect(); mo.disconnect(); cancelAnimationFrame(tick);
      window.removeEventListener("scroll", onScroll); window.removeEventListener("resize", onScroll);
      root.removeEventListener("pointermove", onMove); document.removeEventListener("click", onClick);
    };
  }, []);
  return null;
}
