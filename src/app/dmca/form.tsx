"use client";
// The DMCA notice form: posts multipart to /api/dmca, shows the field errors, then the notice number.
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, Input, Select, Textarea } from "@/components/ui/input";
import { withBase } from "@/lib/base-path";

export function DmcaForm({ domains, selected, referrer, maxFiles, types }: { domains: string[]; selected: string | null; referrer: string | null; maxFiles: number; types: string[] }) {
  const [state, setState] = useState<{ error?: string; field?: string; number?: string }>({});
  const [pending, setPending] = useState(false);
  const [started] = useState(() => Date.now());
  const err = (f: string) => (state.field === f ? state.error : undefined);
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
    <div className="card mt-6 p-6" data-testid="dmca-done">
      <h2 className="text-lg font-semibold">Thank you — your notice was received</h2>
      <p className="mt-2 text-sm">Reference number: <b className="font-mono">{state.number}</b>. We will reply to the e-mail you gave.</p>
    </div>
  );
  return (
    <form onSubmit={submit} className="card mt-6 flex flex-col gap-4 p-6" data-testid="dmca-form" noValidate>
      <input type="hidden" name="referrer" value={referrer ?? ""} />
      <input type="text" name="website" tabIndex={-1} autoComplete="off" aria-hidden className="hidden" />
      <Field label="Site *" error={err("domain")}>
        <Select name="domain" defaultValue={selected ?? ""} required>
          <option value="" disabled>Choose the site</option>
          {domains.map((d) => <option key={d} value={d}>{d}</option>)}
        </Select>
      </Field>
      <Field label="URLs of the infringing material *" hint="One URL per line" error={err("urls")}>
        <Textarea name="urls" rows={5} placeholder="https://…" required className="font-mono text-xs" />
      </Field>
      <Field label="Description *" hint="Identify the copyrighted work and explain the infringement; a link to the original if you have one" error={err("description")}>
        <Textarea name="description" rows={5} required />
      </Field>
      <Field label={`Attachments (up to ${maxFiles} files, 10 MB each)`} hint={types.join(", ")} error={err("files")}>
        <input type="file" name="files" multiple accept={types.map((t) => `.${t}`).join(",")} className="text-sm" data-testid="dmca-files" />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Your e-mail *" error={err("email")}><Input name="email" type="email" required autoComplete="email" /></Field>
        <Field label="Full name *" error={err("name")}><Input name="name" required autoComplete="name" /></Field>
        <Field label="Company / rights holder"><Input name="company" autoComplete="organization" /></Field>
        <Field label="Phone"><Input name="phone" autoComplete="tel" /></Field>
      </div>
      <div className="flex flex-col gap-2 text-sm">
        <label className="flex items-start gap-2"><input type="checkbox" name="goodFaith" value="1" className="mt-1" />
          <span>I have a good faith belief that use of the material in the manner complained of is not authorized by the copyright owner, its agent, or the law. *</span></label>
        <label className="flex items-start gap-2"><input type="checkbox" name="accuracy" value="1" className="mt-1" />
          <span>The information in this notice is accurate, and under penalty of perjury, I am the owner, or authorized to act on behalf of the owner, of the copyright that is allegedly infringed. *</span></label>
        {err("statements") && <p className="text-xs text-negative">{err("statements")}</p>}
      </div>
      <Field label="Electronic signature *" hint="Type your full name" error={err("signature")}><Input name="signature" required /></Field>
      {state.field === "form" && <p className="text-sm text-negative" role="alert">{state.error}</p>}
      <div className="flex justify-end"><Button variant="primary" disabled={pending}>{pending ? "Sending…" : "Send notice"}</Button></div>
    </form>
  );
}
