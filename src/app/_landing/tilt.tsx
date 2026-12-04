"use client";
// The first screen's inventory board has a little weight: it leans a few degrees after the cursor and
// drifts up slower than the page as it scrolls. Springs (Motion), so it never snaps; off under reduced motion.
import { useRef } from "react";
import { LazyMotion, domAnimation, m, useReducedMotion, useScroll, useSpring, useTransform } from "motion/react";

const SPRING = { stiffness: 140, damping: 18, mass: 0.6 };

export function Tilt({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const calm = useReducedMotion();
  const rotateX = useSpring(0, SPRING), rotateY = useSpring(0, SPRING);
  const { scrollY } = useScroll();
  const y = useSpring(useTransform(scrollY, [0, 700], [0, -34]), { stiffness: 120, damping: 26 });
  const onMove = (e: React.PointerEvent) => {
    if (calm || e.pointerType !== "mouse" || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    rotateY.set(((e.clientX - r.left) / r.width - 0.5) * 6);
    rotateX.set(-((e.clientY - r.top) / r.height - 0.5) * 6);
  };
  const onLeave = () => { rotateX.set(0); rotateY.set(0); };
  return (
    <LazyMotion features={domAnimation}>
      <m.div ref={ref} onPointerMove={onMove} onPointerLeave={onLeave} style={{ rotateX, rotateY, y: calm ? 0 : y, transformPerspective: 1200 }}>{children}</m.div>
    </LazyMotion>
  );
}
