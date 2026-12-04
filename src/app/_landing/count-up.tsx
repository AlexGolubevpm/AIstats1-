"use client";
// A number that counts up once it scrolls into view. The server renders the final value (no script — still right).
import { useEffect, useRef, useState } from "react";
import { compact } from "@/server/domain/landing";

const fmt = (v: number, kind: "compact" | "percent" | "int") => (kind === "compact" ? compact(v) : kind === "percent" ? `${Math.round(v * 100)}%` : String(Math.round(v)));

export function CountUp({ value, kind = "compact", ms = 1600 }: { value: number; kind?: "compact" | "percent" | "int"; ms?: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [shown, setShown] = useState(value);
  useEffect(() => {
    const el = ref.current;
    if (!el || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let raf = 0;
    const io = new IntersectionObserver(([e]) => {
      if (!e.isIntersecting) return;
      io.disconnect();
      const t0 = performance.now();
      const tick = (t: number) => {
        const k = Math.min(1, (t - t0) / ms), eased = 1 - Math.pow(1 - k, 4);
        setShown(value * eased);
        if (k < 1) raf = requestAnimationFrame(tick); else setShown(value);
      };
      setShown(0);
      raf = requestAnimationFrame(tick);
    }, { threshold: 0.4 });
    io.observe(el);
    return () => { io.disconnect(); cancelAnimationFrame(raf); };
  }, [value, ms]);
  return <span ref={ref} className="lp-num" data-value={fmt(value, kind)}>{fmt(shown, kind)}</span>;
}
