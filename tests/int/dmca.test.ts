import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildNetwork } from "@tests/factories/network";
import { config } from "@/server/config";
import { digestData } from "@/server/queries/digest";
import { DMCA_LIMITS, dmcaDigest, getComplaint, listComplaints, submitComplaint, updateComplaint, type DmcaInput } from "@/server/services/dmca";
import { saveSlackSettings, saveSlackToken } from "@/server/services/slack";
import { saveTelegramSettings, saveTelegramToken } from "@/server/services/telegram";
import { resetDb, testDb } from "./helpers";

const db = testDb();
const cfg = config({ APP_SECRET: "test-secret", APP_URL: "https://xhubtraffic.com" });
const TG = "123456789:AAtesttokentesttokentesttokentest_x";
const SL = ["xoxb", "1111111111", "2222222222222", "a".repeat(24)].join("-");

/** Telegram and Slack at once: records what each got. */
function fakeChats(fail: "telegram" | "slack" | null = null) {
  const tg: string[] = [], sl: string[] = [];
  const fetchImpl = (async (u: URL | string, init?: RequestInit) => {
    const url = String(u), body = init?.body ? JSON.parse(String(init.body)) : {};
    if (url.includes("slack")) {
      if (url.endsWith("auth.test")) return Response.json({ ok: true, team: "Mavs", user: "bot" });
      if (fail === "slack") return Response.json({ ok: false, error: "not_in_channel" });
      sl.push(body.text); return Response.json({ ok: true, ts: "1" });
    }
    if (url.endsWith("getMe")) return Response.json({ ok: true, result: { username: "b" } });
    if (fail === "telegram") return Response.json({ ok: false, description: "Forbidden" }, { status: 403 });
    tg.push(body.text); return Response.json({ ok: true, result: { message_id: 1 } });
  }) as typeof fetch;
  return { fetchImpl, tg, sl };
}

let domain = "";
const notice = (o: Partial<DmcaInput> = {}): DmcaInput => ({ domain, urls: `https://${domain}/video/1\nhttps://${domain}/video/2`, description: "My film «Blue» is uploaded without permission",
  email: "legal@studio.com", name: "Jane Roe", company: "Studio", signature: "Jane Roe", goodFaith: true, accuracy: true, ...o });
const file = (name: string, size = 100) => ({ name, type: "application/pdf", size, data: Buffer.alloc(size, 1) });

beforeEach(async () => {
  await resetDb();
  await buildNetwork(db);
  domain = (await db.site.findFirstOrThrow({ where: { status: { not: "ARCHIVED" } }, orderBy: { domain: "asc" } })).domain;
  const c = fakeChats();
  await saveTelegramToken(db, cfg, TG, c.fetchImpl);
  await saveTelegramSettings(db, { chatId: "4242", chatTitle: "x", hour: 9, minAmount: 30, enabled: true });
  await saveSlackToken(db, cfg, SL, c.fetchImpl);
  await saveSlackSettings(db, { channelId: "C0AAAAAA1", channelName: "x", enabled: true });
});

describe("DMCA notices (ADR 0024)", () => {
  it("a notice is stored with its files and announced at once in Telegram and Slack; the journal has it", async () => {
    const c = fakeChats();
    const r = await submitComplaint(db, cfg, notice(), [file("proof.pdf"), file("shot.PNG", 2048)], { ip: "1.2.3.4", userAgent: "UA", referrer: `https://${domain}/video/1` }, c.fetchImpl);
    expect(r.number).toBe(1);
    const got = (await getComplaint(db, r.id))!;
    expect(got).toMatchObject({ domain, status: "NEW", email: "legal@studio.com", statements: true, referrer: `https://${domain}/video/1`, urls: [`https://${domain}/video/1`, `https://${domain}/video/2`] });
    expect(got.siteId).not.toBeNull();
    expect(got.ipHash).not.toContain("1.2.3.4");
    expect(got.files.map((f) => [f.name, f.mime, f.size])).toEqual([["proof.pdf", "application/pdf", 100], ["shot.PNG", "image/png", 2048]]);
    expect(c.tg).toHaveLength(1);
    expect(c.tg[0]).toContain(`🚨 <b>DMCA DMCA-0001 · ${domain}</b>`);
    expect(c.tg[0]).toContain("https://xhubtraffic.com/complaints");
    expect(c.sl).toHaveLength(1);
    expect(c.sl[0]).toContain(`🚨 *DMCA DMCA-0001 · ${domain}*`);
    expect(got.history.map((h) => h.after)).toEqual(["NEW"]);
  });

  it("everything a notice needs is checked, in plain words for the complainant", async () => {
    const c = fakeChats();
    const fails = async (o: Partial<DmcaInput>, files: ReturnType<typeof file>[] = []) =>
      submitComplaint(db, cfg, notice(o), files, { ip: "9.9.9.9" }, c.fetchImpl).then(() => null, (e) => [e.field, e.message]);
    expect(await fails({ domain: "other.com" })).toEqual(["domain", "Choose the site from the list"]);
    expect(await fails({ urls: "" })).toEqual(["urls", "List at least one URL of the infringing material"]);
    expect((await fails({ urls: "hello https://x.com/1" }))![1]).toContain("Not a URL: hello");
    expect(await fails({ urls: Array.from({ length: DMCA_LIMITS.urls + 1 }, (_, i) => `https://a.com/${i}`).join("\n") })).toEqual(["urls", "At most 200 URLs in one notice"]);
    expect((await fails({ description: "short" }))![0]).toBe("description");
    expect(await fails({ email: "no-at" })).toEqual(["email", "Enter a valid e-mail: we reply there"]);
    expect((await fails({ accuracy: false }))![0]).toBe("statements");
    expect((await fails({ signature: " " }))![0]).toBe("signature");
    expect((await fails({}, [file("x.exe")]))![1]).toContain("allowed types");
    expect((await fails({}, [file("big.pdf", DMCA_LIMITS.fileBytes + 1)]))![1]).toContain("up to 10 MB");
    expect((await fails({}, Array.from({ length: 6 }, (_, i) => file(`${i}.pdf`))))![1]).toContain("at most 5 files");
    expect(await db.dmcaComplaint.count()).toBe(0);
    expect(c.tg).toHaveLength(0);
  });

  it("more than five an hour from one address is refused; a failed alert never loses the notice", async () => {
    const c = fakeChats("telegram");
    for (let i = 0; i < 5; i++) await submitComplaint(db, cfg, notice(), [], { ip: "5.5.5.5" }, c.fetchImpl);
    await expect(submitComplaint(db, cfg, notice(), [], { ip: "5.5.5.5" }, c.fetchImpl)).rejects.toMatchObject({ field: "form" });
    await submitComplaint(db, cfg, notice(), [], { ip: "6.6.6.6" }, c.fetchImpl); // another address
    expect(await db.dmcaComplaint.count()).toBe(6);
    expect(c.sl).toHaveLength(6); // Slack still told
    expect(await db.ingestRun.count({ where: { source: "telegram", job: "dmca:alert", status: "failed" } })).toBe(6);
  });

  it("the form posts to /api/dmca: multipart with files; a honeypot or a too-fast post stores nothing", async () => {
    vi.stubEnv("APP_SECRET", "test-secret");
    const { POST } = await import("@/app/api/dmca/route");
    const form = (extra: Record<string, string> = {}) => {
      const f = new FormData();
      for (const [k, v] of Object.entries({ domain, urls: `https://${domain}/v/9`, description: "My photo is used without a licence", email: "a@b.co", name: "Ann Lee",
        signature: "Ann Lee", goodFaith: "1", accuracy: "1", t: String(Date.now() - 60_000), ...extra })) f.set(k, v);
      f.append("files", new File([new Uint8Array([1, 2, 3])], "proof.pdf", { type: "application/pdf" }));
      return f;
    };
    const post = (f: FormData) => POST(new Request("https://xhubtraffic.com/api/dmca", { method: "POST", body: f, headers: { "x-forwarded-for": "7.7.7.7" } }));
    let r = await post(form());
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true, number: "DMCA-0001" });
    expect(await db.dmcaFile.count()).toBe(1);
    r = await post(form({ email: "" }));
    expect(r.status).toBe(400);
    expect(await r.json()).toMatchObject({ field: "email" });
    expect((await (await post(form({ website: "http://spam" }))).json())).toEqual({ ok: true, number: "DMCA-0000" });
    expect((await (await post(form({ t: String(Date.now()) }))).json())).toEqual({ ok: true, number: "DMCA-0000" });
    expect(await db.dmcaComplaint.count()).toBe(1);
    vi.unstubAllEnvs();
  });

  it("the team: take in work, close with a result, reopen; every step in the history; lists by status", async () => {
    const { id } = await submitComplaint(db, cfg, notice(), [], { ip: "1.1.1.1" }, fakeChats().fetchImpl);
    await updateComplaint(db, id, { action: "take", assignee: "Даниил" });
    expect((await listComplaints(db, "IN_PROGRESS")).map((c) => [c.assignee, c.urls.length])).toEqual([["Даниил", 2]]);
    await expect(updateComplaint(db, id, { action: "close", resolution: null })).rejects.toMatchObject({ field: "resolution" });
    await updateComplaint(db, id, { action: "close", resolution: "REMOVED", note: "Видео удалены с сайта" });
    let c = (await getComplaint(db, id))!;
    expect(c).toMatchObject({ status: "CLOSED", resolution: "REMOVED", note: "Видео удалены с сайта" });
    expect(c.closedAt).not.toBeNull();
    await expect(updateComplaint(db, id, { action: "take" })).rejects.toThrow(/закрыта/);
    await updateComplaint(db, id, { action: "reopen" });
    c = (await getComplaint(db, id))!;
    expect(c).toMatchObject({ status: "IN_PROGRESS", resolution: null, closedAt: null });
    expect(c.history.map((h) => h.after)).toEqual(["NEW", "IN_PROGRESS", "CLOSED · REMOVED", "IN_PROGRESS"]);
    expect(await listComplaints(db, "NEW")).toEqual([]);
  });

  it("the morning digest: new of the report's days, waiting, in progress, overdue past 48 h; nothing — no block", async () => {
    const day = "2026-09-21", now = new Date("2026-09-22T06:30:00Z");
    expect(await dmcaDigest(db, day, day, now)).toBeNull();
    const a = await submitComplaint(db, cfg, notice(), [], { ip: "1.1.1.1" }, fakeChats().fetchImpl);
    const b = await submitComplaint(db, cfg, notice(), [], { ip: "1.1.1.1" }, fakeChats().fetchImpl);
    await db.dmcaComplaint.update({ where: { id: a.id }, data: { createdAt: new Date("2026-09-19T10:00:00Z") } });
    await db.dmcaComplaint.update({ where: { id: b.id }, data: { createdAt: new Date("2026-09-21T12:00:00Z"), status: "IN_PROGRESS" } });
    expect(await dmcaDigest(db, day, day, now)).toEqual({ fresh: [{ number: 2, domain, urls: 2, at: "2026-09-21T12:00:00.000Z" }], newOpen: 1, inProgress: 1,
      overdue: [{ number: 1, domain, hours: 68, status: "NEW" }] });
    const d = await digestData(db, day, now);
    expect(d.dmca).toMatchObject({ newOpen: 1, inProgress: 1, slaH: 48 });
  });
});
