"use client";
// The DMCA notice form: posts multipart to /api/dmca, shows the field errors, then the notice number.
// Four short steps on one screen — where, what, who, statements — in the landing's look (landing.css).
// It helps as it is filled: hints under the fields, «?» tips, a live count of the links, and a checklist
// on the side that ticks itself (the same rules the server checks; the server still has the last word).
import { useRef, useState } from "react";
import { withBase } from "@/lib/base-path";
import { Arrow, IconCheck, IconMail, IconUpload } from "../_landing/icons";

const size = (n: number) => (n >= 1_048_576 ? `${(n / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const isUrl = (s: string) => { try { return /^https?:$/.test(new URL(s).protocol); } catch { return false; } };

interface Progress { site: boolean; urls: number; badUrls: number; description: boolean; who: boolean; statements: boolean; signature: boolean }
const EMPTY: Progress = { site: false, urls: 0, badUrls: 0, description: false, who: false, statements: false, signature: false };

function read(f: HTMLFormElement): Progress {
  const v = (n: string) => String(new FormData(f).get(n) ?? "").trim();
  const lines = v("urls").split(/[\s,]+/).filter(Boolean); // the server's own split (parseUrls)
  return {
    site: !!v("domain"), urls: lines.filter(isUrl).length, badUrls: lines.filter((l) => !isUrl(l)).length,
    description: v("description").length >= 10, who: EMAIL.test(v("email")) && v("name").length >= 2,
    statements: v("goodFaith") === "1" && v("accuracy") === "1", signature: v("signature").length >= 2,
  };
}

const Tip = ({ children }: { children: React.ReactNode }) => <span className="lp-tip" tabIndex={0} role="note" aria-label="Hint">?<span>{children}</span></span>;

export function DmcaForm({ domains, selected, referrer, maxFiles, types, slaHours, mail }: {
  domains: string[]; selected: string | null; referrer: string | null; maxFiles: number; types: string[]; slaHours: number; mail: { label: string; href: string } | null;
}) {
  const [state, setState] = useState<{ error?: string; field?: string; number?: string }>({});
  const [pending, setPending] = useState(false);
  const [started] = useState(() => Date.now());
  const [files, setFiles] = useState<{ name: string; size: number }[]>([]);
  const [over, setOver] = useState(false);
  const [p, setP] = useState<Progress>({ ...EMPTY, site: !!selected });
  const input = useRef<HTMLInputElement>(null);
  const err = (f: string) => (state.field === f ? <span className="err" role="alert">{state.error}</span> : null);
  const list = (fl: FileList | null) => setFiles([...(fl ?? [])].map((f) => ({ name: f.name, size: f.size })));
  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setPending(true);
    const fd = new FormData(e.currentTarget);
    fd.set("t", String(started));
    try {
      const r = await fetch(withBase("/api/dmca"), { method: "POST", body: fd });
      const j = (await r.json().catch(() => ({ error: `Error ${r.status}`, field: "form" }))) as { ok?: boolean; number?: string; error?: string; field?: string };
      setState(j.ok ? { number: j.number } : { error: j.error, field: j.field ?? "form" });
    } catch { setState({ error: "Network error. Please try again", field: "form" }); }
    setPending(false);
  };
  const steps: [string, boolean][] = [
    ["The site is chosen", p.site], [p.urls > 0 ? `${p.urls} ${p.urls === 1 ? "link" : "links"} to the material` : "Links to the material", p.urls > 0 && p.badUrls === 0],
    ["The work is described", p.description], ["Your e-mail and name", p.who], ["Both statements confirmed", p.statements], ["Signed", p.signature],
  ];
  const done = steps.filter(([, ok]) => ok).length;
  const sent = !!state.number;

  return (
    <div className="lp-doc-grid">
      <div className="lp-panel" data-reveal style={{ "--i": 3 } as React.CSSProperties}>
        {sent ? (
          <div className="lp-done" data-testid="dmca-done">
            <span className="lp-check"><IconCheck /></span>
            <h3>Thank you — your notice was received</h3>
            <p>Reference number: <b className="lp-mono">{state.number}</b>. We will reply to the e-mail you gave.</p>
          </div>
        ) : (
          <form onSubmit={submit} onInput={(e) => setP(read(e.currentTarget))} onChange={(e) => setP(read(e.currentTarget))} className="lp-form" data-testid="dmca-form" noValidate>
            <input type="hidden" name="referrer" value={referrer ?? ""} />
            <input type="text" name="website" tabIndex={-1} autoComplete="off" aria-hidden style={{ display: "none" }} />

            <fieldset className={`lp-group${p.site && p.urls > 0 && p.badUrls === 0 ? " is-done" : ""}`}>
              <legend><em>1</em>Where is it</legend>
              <label className="lp-field">Site *
                <select name="domain" defaultValue={selected ?? ""} required>
                  <option value="" disabled>Choose the site</option>
                  {domains.map((d) => <option key={d} value={d}>{d}</option>)}
                </select>
                {selected && <span className="hint">Preselected: the site you came from. Change it if the material is on another one.</span>}
                {err("domain")}
              </label>
              <div className="lp-field">
                <span className="lp-label"><label htmlFor="dmca-urls">URLs of the infringing material *</label><Tip>Paste the address of each page where the material is shown — not the home page. One per line.</Tip></span>
                <textarea id="dmca-urls" name="urls" rows={5} placeholder={"https://…/video/…\nhttps://…/video/…"} required className="mono" />
                <span className={`hint${p.badUrls ? " is-warn" : p.urls ? " is-ok" : ""}`} data-testid="dmca-url-hint" aria-live="polite">
                  {p.badUrls ? `${p.badUrls} ${p.badUrls === 1 ? "entry is not a link" : "entries are not links"} — each must start with http:// or https://`
                    : p.urls ? `${p.urls} ${p.urls === 1 ? "link" : "links"} recognised` : "One URL per line"}
                </span>
                {err("urls")}
              </div>
            </fieldset>

            <fieldset className={`lp-group${p.description ? " is-done" : ""}`}>
              <legend><em>2</em>What it infringes</legend>
              <div className="lp-field">
                <span className="lp-label"><label htmlFor="dmca-description">Description *</label><Tip>Name the original work and say who owns it. A link to the original (your site, a store page) speeds the review up.</Tip></span>
                <textarea id="dmca-description" name="description" rows={5} required placeholder="The work that is yours, and how the pages above infringe it" />
                <span className="hint">Identify the copyrighted work and explain the infringement; a link to the original if you have one</span>{err("description")}
              </div>
              <div className="lp-field">Attachments · optional
                <label className={`lp-drop${over ? " is-over" : ""}`}
                  onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
                  onDrop={(e) => { e.preventDefault(); setOver(false); if (input.current && e.dataTransfer.files.length) { input.current.files = e.dataTransfer.files; list(e.dataTransfer.files); } }}>
                  <IconUpload />
                  <span><b>Drop files here</b> or click to choose</span>
                  <span className="hint">Proof of ownership, a power of attorney · up to {maxFiles} files, 10 MB each · {types.join(", ")}</span>
                  <input ref={input} type="file" name="files" multiple accept={types.map((t) => `.${t}`).join(",")} data-testid="dmca-files" onChange={(e) => list(e.currentTarget.files)} aria-label="Attachments" />
                </label>
                {files.length > 0 && <ul className="lp-files" data-testid="dmca-picked">{files.map((f) => <li key={f.name + f.size}><b>{f.name}</b><span>{size(f.size)}</span></li>)}</ul>}
                {err("files")}
              </div>
            </fieldset>

            <fieldset className={`lp-group${p.who ? " is-done" : ""}`}>
              <legend><em>3</em>Who is filing</legend>
              <div className="row">
                <label className="lp-field">Your e-mail *<input name="email" type="email" required autoComplete="email" placeholder="you@company.com" /><span className="hint">We reply here</span>{err("email")}</label>
                <label className="lp-field">Full name *<input name="name" required autoComplete="name" />{err("name")}</label>
              </div>
              <div className="row">
                <label className="lp-field">Company / rights holder<input name="company" autoComplete="organization" /></label>
                <label className="lp-field">Phone<input name="phone" autoComplete="tel" /></label>
              </div>
            </fieldset>

            <fieldset className={`lp-group${p.statements && p.signature ? " is-done" : ""}`}>
              <legend><em>4</em>Statements and signature</legend>
              <label className="lp-tick"><input type="checkbox" name="goodFaith" value="1" />
                <span>I have a good faith belief that use of the material in the manner complained of is not authorized by the copyright owner, its agent, or the law. *</span></label>
              <label className="lp-tick"><input type="checkbox" name="accuracy" value="1" />
                <span>The information in this notice is accurate, and under penalty of perjury, I am the owner, or authorized to act on behalf of the owner, of the copyright that is allegedly infringed. *</span></label>
              {state.field === "statements" && <span className="lp-field">{err("statements")}</span>}
              <div className="lp-field">
                <span className="lp-label"><label htmlFor="dmca-signature">Electronic signature *</label><Tip>Typing your full legal name here has the force of a signature under the DMCA.</Tip></span>
                <input id="dmca-signature" name="signature" required placeholder="Type your full name" />{err("signature")}
              </div>
            </fieldset>

            {state.field === "form" && <span className="lp-field">{err("form")}</span>}
            <div className="lp-form-foot">
              <small>{done === steps.length ? "Everything is in place — ready to send." : `${steps.length - done} of ${steps.length} left before the notice is complete.`}</small>
              <button className="lp-btn lp-btn-primary" disabled={pending}>{pending ? "Sending…" : "Send notice"}<Arrow /></button>
            </div>
          </form>
        )}
      </div>

      <aside className="lp-aside" data-reveal style={{ "--i": 4 } as React.CSSProperties}>
        {!sent && (
          <div className="lp-panel" data-testid="dmca-checklist">
            <h2>Your notice<small>{done} of {steps.length}</small></h2>
            <div className="lp-meter" style={{ "--v": done / steps.length } as React.CSSProperties}><i /></div>
            <ul className="lp-checklist">{steps.map(([label, ok], k) => <li key={k} className={ok ? "is-done" : undefined}>{label}</li>)}</ul>
          </div>
        )}
        <div className="lp-panel">
          <h2>What happens next</h2>
          <ol className="lp-track">
            <li><b>You send the notice</b>You get a reference number right away.</li>
            <li><b>We review it</b>Every notice is read by a person, within {slaHours} hours.</li>
            <li><b>We reply by e-mail</b>To the address you leave in the form.</li>
          </ol>
        </div>
        {mail && <a href={mail.href} className="lp-way" data-testid="dmca-mail"><span className="lp-way-ico"><IconMail /></span><span><small>Prefer e-mail?</small>{mail.label}</span></a>}
      </aside>
    </div>
  );
}
