"use client";
// The contact dock: a «Talk to us» button that follows the page once the first screen is behind, and steps
// aside where the page already shows the contacts ([data-dock-hide]). Telegram, e-mail, or the request form.
import { useEffect, useRef, useState } from "react";
import { Copy } from "./copy";
import { IconBrief, IconChat, IconClose, IconMail, IconTelegram } from "./icons";

interface Way { label: string; href: string }

export function ContactDock({ email, telegram, form }: { email: Way | null; telegram: Way | null; form?: Way }) {
  const [show, setShow] = useState(false);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let past = false, covered = false;
    const apply = () => { const v = past && !covered; setShow(v); if (!v) setOpen(false); };
    const onScroll = () => { past = window.scrollY > 520; apply(); };
    const hide = document.querySelectorAll("[data-dock-hide]");
    const seen = new Set<Element>();
    const io = new IntersectionObserver((es) => { for (const e of es) (e.isIntersecting ? seen.add(e.target) : seen.delete(e.target)); covered = seen.size > 0; apply(); }, { threshold: 0.15 });
    hide.forEach((el) => io.observe(el));
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    const onDown = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    window.addEventListener("keydown", onKey); window.addEventListener("pointerdown", onDown);
    return () => { io.disconnect(); window.removeEventListener("scroll", onScroll); window.removeEventListener("keydown", onKey); window.removeEventListener("pointerdown", onDown); };
  }, []);
  if (!email && !telegram && !form) return null;
  return (
    <div ref={box} className={`lp-dock${show ? " is-show" : ""}${open ? " is-open" : ""}`} data-testid="lp-dock">
      <div className="lp-dock-panel" role="dialog" aria-label="Contact us" aria-hidden={!open} inert={!open}>
        <b>Talk to the ad desk</b>
        {telegram && <a href={telegram.href} target="_blank" rel="noopener noreferrer" className="lp-way"><span className="lp-way-ico"><IconTelegram /></span><span><small>Telegram · fastest</small>{telegram.label}</span></a>}
        {email && <a href={email.href} className="lp-way"><span className="lp-way-ico"><IconMail /></span><span><small>E-mail</small>{email.label}</span><Copy text={email.label} /></a>}
        {form && <a href={form.href} className="lp-way" onClick={() => setOpen(false)}><span className="lp-way-ico"><IconBrief /></span><span><small>Request form</small>{form.label}</span></a>}
      </div>
      <button type="button" className="lp-dock-btn" aria-expanded={open} onClick={() => setOpen((v) => !v)} tabIndex={show ? 0 : -1}>
        <span className="lp-dock-ico">{open ? <IconClose /> : <IconChat />}</span><span>{open ? "Close" : "Talk to us"}</span>
      </button>
    </div>
  );
}
