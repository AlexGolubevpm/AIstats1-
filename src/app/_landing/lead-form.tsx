"use client";
// «Get rates»: who you are, what you want to buy. Posts JSON to /api/leads; the team gets it in Telegram and Slack.
// «Request rates» on a format, niche or site card (pick.ts) lands here with that choice already made.
import { useEffect, useRef, useState } from "react";
import { withBase } from "@/lib/base-path";
import { Arrow, IconCheck, IconClose } from "./icons";
import { PICK_EVENT, type Pick } from "./pick";

const BUDGETS = ["Under $1k / mo", "$1k – $5k / mo", "$5k – $20k / mo", "$20k+ / mo"];

export function LeadForm({ niches, formats, telegram }: { niches: { slug: string; title: string; color: string }[]; formats: { key: string; title: string }[]; telegram?: { label: string; href: string } | null }) {
  const [state, setState] = useState<{ error?: string; field?: string; number?: string }>({});
  const [pending, setPending] = useState(false);
  const [started] = useState(() => Date.now());
  const [pickN, setPickN] = useState<string[]>([]);
  const [pickF, setPickF] = useState<string[]>([]);
  const [sites, setSites] = useState<string[]>([]);
  const [flash, setFlash] = useState(0);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    const add = (xs: string[], x?: string) => (x && !xs.includes(x) ? [...xs, x] : xs);
    const onPick = (e: Event) => {
      const p = (e as CustomEvent<Pick>).detail ?? {};
      setPickF((x) => add(x, p.format)); setPickN((x) => add(x, p.niche)); setSites((x) => add(x, p.site).slice(-12));
      setFlash((n) => n + 1);
      form.current?.querySelector<HTMLInputElement>("input[name=name]")?.focus({ preventScroll: true });
    };
    window.addEventListener(PICK_EVENT, onPick);
    return () => window.removeEventListener(PICK_EVENT, onPick);
  }, []);
  const toggle = (xs: string[], x: string) => (xs.includes(x) ? xs.filter((y) => y !== x) : [...xs, x]);
  const err = (f: string) => (state.field === f ? <span className="err" role="alert">{state.error}</span> : null);
  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setPending(true);
    const fd = new FormData(e.currentTarget);
    const fields = Object.fromEntries([...fd.entries()].map(([k, v]) => [k, String(v)]));
    // the sites picked on the cards travel in the text: the team reads them first
    const body = { ...fields, message: [sites.length ? `Sites: ${sites.join(", ")}` : "", fields.message ?? ""].filter(Boolean).join("\n"), niches: pickN, formats: pickF, t: started };
    try {
      const r = await fetch(withBase("/api/leads"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const j = (await r.json().catch(() => ({ error: `Error ${r.status}`, field: "form" }))) as { ok?: boolean; number?: string; error?: string; field?: string };
      setState(j.ok ? { number: j.number } : { error: j.error, field: j.field ?? "form" });
    } catch { setState({ error: "Network error. Please try again", field: "form" }); }
    setPending(false);
  };
  if (state.number) return (
    <div className="lp-done" data-testid="lp-lead-done">
      <span className="lp-check"><IconCheck /></span>
      <h3>Request received</h3>
      <p>Reference <b className="lp-mono">{state.number}</b>. We&apos;ll reply to your e-mail.</p>
      {telegram && <a href={telegram.href} target="_blank" rel="noopener noreferrer" className="lp-btn lp-btn-sm">Faster on Telegram · {telegram.label}</a>}
    </div>
  );
  return (
    <form ref={form} className={`lp-form${flash ? " is-flash" : ""}`} style={{ animationName: flash % 2 ? "lp-flash-a" : flash ? "lp-flash-b" : undefined }} onSubmit={submit} noValidate data-testid="lp-lead-form">
      <input type="text" name="website" tabIndex={-1} autoComplete="off" aria-hidden style={{ display: "none" }} />
      <div className="row">
        <label className="lp-field">Name<input name="name" autoComplete="name" required />{err("name")}</label>
        <label className="lp-field">Company<input name="company" autoComplete="organization" /></label>
      </div>
      <div className="row">
        <label className="lp-field">Work e-mail<input name="email" type="email" autoComplete="email" required />{err("email")}</label>
        <label className="lp-field">Telegram / Skype<input name="contact" placeholder="@username" /></label>
      </div>
      {niches.length > 0 && (
        <div className="lp-field">Niches
          <div className="lp-picks">{niches.map((n) => (
            <button key={n.slug} type="button" className={`lp-chip${pickN.includes(n.slug) ? " is-on" : ""}`} aria-pressed={pickN.includes(n.slug)} onClick={() => setPickN((x) => toggle(x, n.slug))} style={{ "--c": n.color } as React.CSSProperties}><i />{n.title}</button>
          ))}</div>
        </div>
      )}
      {formats.length > 0 && (
        <div className="lp-field">Formats
          <div className="lp-picks">{formats.map((f) => (
            <button key={f.key} type="button" className={`lp-chip${pickF.includes(f.key) ? " is-on" : ""}`} aria-pressed={pickF.includes(f.key)} onClick={() => setPickF((x) => toggle(x, f.key))}>{f.title}</button>
          ))}</div>
        </div>
      )}
      {sites.length > 0 && (
        <div className="lp-field">Sites
          <div className="lp-picks" data-testid="lp-lead-sites">{sites.map((d) => (
            <button key={d} type="button" className="lp-chip is-on" onClick={() => setSites((x) => x.filter((y) => y !== d))} aria-label={`Remove ${d}`}>{d}<IconClose /></button>
          ))}</div>
        </div>
      )}
      <label className="lp-field">Monthly budget
        <select name="budget" defaultValue=""><option value="">Not sure yet</option>{BUDGETS.map((b) => <option key={b} value={b}>{b}</option>)}</select>
      </label>
      <label className="lp-field">What are you promoting?<textarea name="message" rows={3} placeholder="Offer, target geos, anything we should know" />{err("message")}</label>
      {state.field === "form" && <span className="lp-field"><span className="err" role="alert">{state.error}</span></span>}
      <div className="lp-form-foot">
        <small>We reply to the e-mail you leave here.</small>
        <button className="lp-btn lp-btn-primary" disabled={pending}>{pending ? "Sending…" : "Get rates"}<Arrow /></button>
      </div>
    </form>
  );
}
