"use client";
// The DMCA notice form: posts multipart to /api/dmca, shows the field errors, then the notice number.
// Four short steps on one screen — where, what, who, statements — in the landing's look (landing.css).
import { useRef, useState } from "react";
import { withBase } from "@/lib/base-path";
import { Arrow, IconCheck, IconUpload } from "../_landing/icons";

const size = (n: number) => (n >= 1_048_576 ? `${(n / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

export function DmcaForm({ domains, selected, referrer, maxFiles, types }: { domains: string[]; selected: string | null; referrer: string | null; maxFiles: number; types: string[] }) {
  const [state, setState] = useState<{ error?: string; field?: string; number?: string }>({});
  const [pending, setPending] = useState(false);
  const [started] = useState(() => Date.now());
  const [files, setFiles] = useState<{ name: string; size: number }[]>([]);
  const [over, setOver] = useState(false);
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
  if (state.number) return (
    <div className="lp-done" data-testid="dmca-done">
      <span className="lp-check"><IconCheck /></span>
      <h3>Thank you — your notice was received</h3>
      <p>Reference number: <b className="lp-mono">{state.number}</b>. We will reply to the e-mail you gave.</p>
    </div>
  );
  return (
    <form onSubmit={submit} className="lp-form" data-testid="dmca-form" noValidate>
      <input type="hidden" name="referrer" value={referrer ?? ""} />
      <input type="text" name="website" tabIndex={-1} autoComplete="off" aria-hidden style={{ display: "none" }} />

      <fieldset className="lp-group">
        <legend><em>01</em>Where is it</legend>
        <label className="lp-field">Site *
          <select name="domain" defaultValue={selected ?? ""} required>
            <option value="" disabled>Choose the site</option>
            {domains.map((d) => <option key={d} value={d}>{d}</option>)}
          </select>
          {err("domain")}
        </label>
        <label className="lp-field">URLs of the infringing material *
          <textarea name="urls" rows={5} placeholder="https://…" required className="mono" />
          <span className="hint">One URL per line</span>{err("urls")}
        </label>
      </fieldset>

      <fieldset className="lp-group">
        <legend><em>02</em>What it infringes</legend>
        <label className="lp-field">Description *
          <textarea name="description" rows={5} required />
          <span className="hint">Identify the copyrighted work and explain the infringement; a link to the original if you have one</span>{err("description")}
        </label>
        <div className="lp-field">Attachments
          <label className={`lp-drop${over ? " is-over" : ""}`}
            onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
            onDrop={(e) => { e.preventDefault(); setOver(false); if (input.current && e.dataTransfer.files.length) { input.current.files = e.dataTransfer.files; list(e.dataTransfer.files); } }}>
            <IconUpload />
            <span><b>Drop files here</b> or click to choose</span>
            <span className="hint">Up to {maxFiles} files, 10 MB each · {types.join(", ")}</span>
            <input ref={input} type="file" name="files" multiple accept={types.map((t) => `.${t}`).join(",")} data-testid="dmca-files" onChange={(e) => list(e.currentTarget.files)} aria-label="Attachments" />
          </label>
          {files.length > 0 && <ul className="lp-files" data-testid="dmca-picked">{files.map((f) => <li key={f.name + f.size}><b>{f.name}</b><span>{size(f.size)}</span></li>)}</ul>}
          {err("files")}
        </div>
      </fieldset>

      <fieldset className="lp-group">
        <legend><em>03</em>Who is filing</legend>
        <div className="row">
          <label className="lp-field">Your e-mail *<input name="email" type="email" required autoComplete="email" />{err("email")}</label>
          <label className="lp-field">Full name *<input name="name" required autoComplete="name" />{err("name")}</label>
        </div>
        <div className="row">
          <label className="lp-field">Company / rights holder<input name="company" autoComplete="organization" /></label>
          <label className="lp-field">Phone<input name="phone" autoComplete="tel" /></label>
        </div>
      </fieldset>

      <fieldset className="lp-group">
        <legend><em>04</em>Statements and signature</legend>
        <label className="lp-tick"><input type="checkbox" name="goodFaith" value="1" />
          <span>I have a good faith belief that use of the material in the manner complained of is not authorized by the copyright owner, its agent, or the law. *</span></label>
        <label className="lp-tick"><input type="checkbox" name="accuracy" value="1" />
          <span>The information in this notice is accurate, and under penalty of perjury, I am the owner, or authorized to act on behalf of the owner, of the copyright that is allegedly infringed. *</span></label>
        {state.field === "statements" && <span className="lp-field">{err("statements")}</span>}
        <label className="lp-field">Electronic signature *<input name="signature" required placeholder="Type your full name" />{err("signature")}</label>
      </fieldset>

      {state.field === "form" && <span className="lp-field">{err("form")}</span>}
      <div className="lp-form-foot">
        <small>We reply to the e-mail you leave here.</small>
        <button className="lp-btn lp-btn-primary" disabled={pending}>{pending ? "Sending…" : "Send notice"}<Arrow /></button>
      </div>
    </form>
  );
}
