"use client";
// «Get rates»: who you are, what you want to buy. Posts JSON to /api/leads; the team gets it in Telegram and Slack.
import { useState } from "react";
import { withBase } from "@/lib/base-path";

const BUDGETS = ["Under $1k / mo", "$1k – $5k / mo", "$5k – $20k / mo", "$20k+ / mo"];

export function LeadForm({ niches, formats }: { niches: { slug: string; title: string; color: string }[]; formats: { key: string; title: string }[] }) {
  const [state, setState] = useState<{ error?: string; field?: string; number?: string }>({});
  const [pending, setPending] = useState(false);
  const [started] = useState(() => Date.now());
  const [pickN, setPickN] = useState<string[]>([]);
  const [pickF, setPickF] = useState<string[]>([]);
  const toggle = (xs: string[], x: string) => (xs.includes(x) ? xs.filter((y) => y !== x) : [...xs, x]);
  const err = (f: string) => (state.field === f ? <span className="err" role="alert">{state.error}</span> : null);
  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setPending(true);
    const fd = new FormData(e.currentTarget);
    const body = { ...Object.fromEntries([...fd.entries()].map(([k, v]) => [k, String(v)])), niches: pickN, formats: pickF, t: started };
    try {
      const r = await fetch(withBase("/api/leads"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const j = (await r.json().catch(() => ({ error: `Error ${r.status}`, field: "form" }))) as { ok?: boolean; number?: string; error?: string; field?: string };
      setState(j.ok ? { number: j.number } : { error: j.error, field: j.field ?? "form" });
    } catch { setState({ error: "Network error. Please try again", field: "form" }); }
    setPending(false);
  };
  if (state.number) return (
    <div className="lp-done" data-testid="lp-lead-done">
      <span className="lp-check"><svg viewBox="0 0 24 24" fill="none" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg></span>
      <h3>Request received</h3>
      <p>Reference <b className="lp-mono">{state.number}</b>. We&apos;ll reply to your e-mail shortly.</p>
    </div>
  );
  return (
    <form className="lp-form" onSubmit={submit} noValidate data-testid="lp-lead-form">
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
      <label className="lp-field">Monthly budget
        <select name="budget" defaultValue=""><option value="">Not sure yet</option>{BUDGETS.map((b) => <option key={b} value={b}>{b}</option>)}</select>
      </label>
      <label className="lp-field">What are you promoting?<textarea name="message" rows={3} placeholder="Offer, target geos, anything we should know" />{err("message")}</label>
      {state.field === "form" && <span className="lp-field"><span className="err" role="alert">{state.error}</span></span>}
      <div className="lp-form-foot">
        <small>We reply to the e-mail you leave here.</small>
        <button className="lp-btn lp-btn-primary" disabled={pending}>{pending ? "Sending…" : "Get rates"}
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
        </button>
      </div>
    </form>
  );
}
