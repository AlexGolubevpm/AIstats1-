"use client";
// The hairline at the top of the page: how far it is read. A spring follows the scroll, so it glides instead of jumping.
import { LazyMotion, domAnimation, m, useScroll, useSpring } from "motion/react";

export function Progress() {
  const { scrollYProgress } = useScroll();
  const scaleX = useSpring(scrollYProgress, { stiffness: 170, damping: 30, restDelta: 0.001 });
  return <LazyMotion features={domAnimation}><div className="lp-progress" aria-hidden><m.i style={{ scaleX }} /></div></LazyMotion>;
}
