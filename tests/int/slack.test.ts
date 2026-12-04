import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildNetwork } from "@tests/factories/network";
import { config } from "@/server/config";
import { runJob } from "@/server/jobs/handlers";
import { LocalRawStore } from "@/server/ingest/raw-store";
import { SLACK_PACE, SLACK_SETTING, checkSlackChannel, slackLastRuns, splitSlack, disconnectSlack, parseSlackChannel, listSlackChannels, saveSlackSettings, saveSlackToken, sendSlackNow, slackTick, slackView } from "@/server/services/slack";
import { digestText, digestTick, saveTelegramSettings, saveTelegramToken } from "@/server/services/telegram";
import { digestToSlack } from "@/lib/digest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { resetDb, testDb } from "./helpers";

const db = testDb();
const cfg = config({ APP_SECRET: "test-secret", APP_URL: "https://stat.test/" });
// Assembled at runtime so secret scanners do not mistake the fake for a real token.
const TOKEN = ["xoxb", "1111111111", "2222222222222", "a".repeat(24)].join("-");
const D = (s: string) => new Date(`${s}T00:00:00Z`);

/** A fake Slack Web API: records the calls, answers auth.test / conversations.list / chat.postMessage. */
function fakeSlack(over: Partial<Record<string, () => Response>> = {}) {
  const calls: { method: string; url: string; auth: string | null; body: Record<string, unknown> | null }[] = [];
  const fetchImpl = (async (u: URL | string, init?: RequestInit) => {
    const url = String(u), method = url.split("/").pop()!.split("?")[0];
    calls.push({ method, url, auth: new Headers(init?.headers).get("authorization"), body: init?.body ? JSON.parse(String(init.body)) : null });
    if (over[method]) return over[method]!();
    if (method === "auth.test") return Response.json({ ok: true, team: "Mavs", user: "tubestat" });
    if (method === "conversations.list") return Response.json(url.includes("cursor=") ? { ok: true, channels: [{ id: "C0AAAAAA3", name: "general" }] }
      : { ok: true, channels: [{ id: "C0AAAAAA1", name: "tube-stats", is_member: true }, { id: "G0AAAAAA2", name: "money", is_private: true, is_member: true }], response_metadata: { next_cursor: "abc" } });
    return Response.json({ ok: true, ts: "1.0" });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

beforeAll(async () => { const { RETRY_MS } = await import("@/server/services/telegram"); RETRY_MS.splice(0, RETRY_MS.length, 0, 0); SLACK_PACE.betweenMs = 0; SLACK_PACE.maxWaitMs = 0; });
beforeEach(async () => { await resetDb(); await buildNetwork(db); });

describe("slack", () => {
  it("the token is checked with auth.test and stored encrypted; channels come from conversations.list (all pages, the bot's first); settings validate; disconnect forgets it", async () => {
    const sl = fakeSlack();
    await expect(saveSlackToken(db, cfg, "xoxp-user-token", sl.fetchImpl)).rejects.toThrow(/xoxb/);
    expect(sl.calls).toHaveLength(0);
    expect(await saveSlackToken(db, cfg, ` ${TOKEN} `, sl.fetchImpl)).toBe("Mavs");
    expect(sl.calls[0]).toMatchObject({ method: "auth.test", url: "https://slack.com/api/auth.test", auth: `Bearer ${TOKEN}` });
    expect((await db.appSetting.findUniqueOrThrow({ where: { key: SLACK_SETTING } })).value).not.toContain(TOKEN.slice(5));
    expect(await slackView(db)).toEqual({ team: "Mavs", bot: "tubestat", channelId: null, channelName: null, enabled: true });
    expect(await listSlackChannels(db, cfg, sl.fetchImpl)).toEqual([
      { id: "G0AAAAAA2", name: "money", private: true, member: true }, { id: "C0AAAAAA1", name: "tube-stats", private: false, member: true },
      { id: "C0AAAAAA3", name: "general", private: false, member: false }]);
    expect(sl.calls.filter((c) => c.method === "conversations.list")).toHaveLength(2);
    await expect(saveSlackSettings(db, { channelId: "#general", enabled: true })).rejects.toThrow(/канал/);
    await saveSlackSettings(db, { channelId: "C0AAAAAA1", channelName: "tube-stats", enabled: true });
    expect(await slackView(db)).toMatchObject({ channelId: "C0AAAAAA1", channelName: "tube-stats" });
    const bad = fakeSlack({ "auth.test": () => Response.json({ ok: false, error: "invalid_auth" }) });
    const err = await saveSlackToken(db, cfg, TOKEN.replace("aaa", "zzz"), bad.fetchImpl).catch((e: Error) => e.message);
    expect(err).toBe("Slack: токен не подошёл — возьмите Bot User OAuth Token (xoxb-…) на странице OAuth & Permissions");
    await disconnectSlack(db);
    expect(await slackView(db)).toBeNull();
  });

  it("«send now» posts the week and the day in Slack mrkdwn to the channel; a bot outside the channel gets a clear error", async () => {
    const sl = fakeSlack();
    await saveSlackToken(db, cfg, TOKEN, sl.fetchImpl);
    await saveSlackSettings(db, { channelId: "C0AAAAAA1", channelName: "tube-stats", enabled: true });
    const now = new Date("2026-09-22T12:00:00Z");
    expect(await sendSlackNow(db, cfg, sl.fetchImpl, now, "week")).toBe("2026-09-20");
    expect(await sendSlackNow(db, cfg, sl.fetchImpl, now, "day")).toBe("2026-09-21");
    const posts = sl.calls.filter((c) => c.method === "chat.postMessage");
    expect(posts.map((c) => String(c.body!.text).split("\n")[0])).toEqual(["📅 *TubeStat · неделя 14–20 сентября*", "📊 *TubeStat · понедельник, 21 сентября*"]);
    expect(posts.every((c) => c.body!.channel === "C0AAAAAA1" && c.body!.unfurl_links === false && !/<\/?(b|i|pre)>/.test(String(c.body!.text)))).toBe(true);
    expect(String(posts[1].body!.text)).toContain("<https://stat.test/overview?preset=yesterday|Открыть сводку>");
    expect((await db.ingestRun.findMany({ where: { source: "slack" }, orderBy: { startedAt: "asc" } })).map((r) => [r.job, r.status])).toEqual([["digest:week", "ok"], ["digest", "ok"]]);
    const out = fakeSlack({ "chat.postMessage": () => Response.json({ ok: false, error: "not_in_channel" }) });
    await expect(sendSlackNow(db, cfg, out.fetchImpl, now)).rejects.toThrow("Slack: бота нет в канале — пригласите его: /invite @бот");
    expect(JSON.stringify(await db.ingestRun.findMany({ where: { source: "slack" } }))).not.toContain(TOKEN);
  });

  it("the digest job sends to Telegram and Slack; Slack follows the Telegram block's hour, has its own sent marks; off — skipped", async () => {
    const sl = fakeSlack();
    await saveSlackToken(db, cfg, TOKEN, sl.fetchImpl);
    await saveSlackSettings(db, { channelId: "C0AAAAAA1", channelName: "tube-stats", enabled: true });
    await db.ingestRun.create({ data: { source: "derive", job: "derive", dateFrom: D("2026-09-18"), dateTo: D("2026-09-21"), status: "ok", startedAt: new Date("2026-09-22T04:45:00Z") } });
    // No Telegram: the default hour (09:00 MSK = 06:00 UTC).
    expect((await slackTick(db, cfg, sl.fetchImpl, new Date("2026-09-22T05:30:00Z"))).skipped).toContain("в 9:00 МСК");
    // Telegram connected at 11:00 MSK: Slack waits for that hour too; one job run sends to both.
    const tg = (async (u: URL | string) => Response.json({ ok: true, result: String(u).endsWith("getMe") ? { username: "b" } : { message_id: 1 } })) as typeof fetch;
    await saveTelegramToken(db, cfg, "123456789:AAtesttokentesttokentesttokentest_x", tg);
    await saveTelegramSettings(db, { chatId: "4242", chatTitle: "x", hour: 11, minAmount: 30, enabled: true });
    expect((await slackTick(db, cfg, sl.fetchImpl, new Date("2026-09-22T07:00:00Z"))).skipped).toContain("в 11:00 МСК");
    const both = (async (u: URL | string, init?: RequestInit) => (String(u).includes("slack.com") ? sl.fetchImpl(u, init) : tg(u))) as typeof fetch;
    const raw = new LocalRawStore(mkdtempSync(path.join(tmpdir(), "raw-")));
    expect((await runJob("digest", { db, cfg, raw, fetchImpl: both, now: new Date("2026-09-22T08:00:00Z") })).status).toBe("ok");
    expect(sl.calls.filter((c) => c.method === "chat.postMessage")).toHaveLength(1);
    expect((await db.appSetting.findUniqueOrThrow({ where: { key: "slack_digest_sent" } })).value).toBe("2026-09-21");
    expect((await slackTick(db, cfg, sl.fetchImpl, new Date("2026-09-22T08:30:00Z"))).skipped).toContain("уже отправлена");
    await saveSlackSettings(db, { enabled: false });
    expect((await slackTick(db, cfg, sl.fetchImpl, new Date("2026-09-23T08:30:00Z"))).skipped).toContain("выключена");
  });

  it("a channel typed by hand (ID or link) is checked with conversations.info; a private one without the bot says to invite it; the list goes past 10 pages", async () => {
    const sl = fakeSlack({
      "conversations.info": () => Response.json({ ok: true, channel: { id: "G0PRIV001", name: "stat-private", is_private: true, is_member: true } }),
    });
    await saveSlackToken(db, cfg, TOKEN, sl.fetchImpl);
    expect(parseSlackChannel(" https://mavs.slack.com/archives/G0PRIV001 ")).toBe("G0PRIV001");
    expect(parseSlackChannel("#stat")).toBeNull();
    await expect(checkSlackChannel(db, cfg, "#stat", sl.fetchImpl)).rejects.toThrow(/ID канала/);
    expect(await checkSlackChannel(db, cfg, "https://mavs.slack.com/archives/G0PRIV001", sl.fetchImpl)).toEqual({ id: "G0PRIV001", name: "stat-private", private: true, member: true });
    expect(sl.calls.at(-1)!.url).toBe("https://slack.com/api/conversations.info?channel=G0PRIV001");

    const missing = fakeSlack({ "conversations.info": () => Response.json({ ok: false, error: "channel_not_found" }) });
    await expect(checkSlackChannel(db, cfg, "G0PRIV002", missing.fetchImpl)).rejects.toThrow("Slack: канал не найден — если он приватный, сначала пригласите бота: /invite @tubestat");

    let n = 0;
    const many = fakeSlack({ "conversations.list": () => Response.json({ ok: true, channels: n++ === 14 ? [{ id: "G0LATE001", name: "late", is_private: true, is_member: true }] : [],
      response_metadata: { next_cursor: n <= 14 ? `p${n}` : "" } }) });
    expect((await listSlackChannels(db, cfg, many.fetchImpl)).map((c) => c.name)).toEqual(["late"]);
  });

  describe("week and month reports", () => {
    const TG_TOKEN = "123456789:AAtesttokentesttokentesttokentest_x";
    const tgFake = () => {
      const calls: string[] = [];
      const fetchImpl = (async (u: URL | string, init?: RequestInit) => {
        if (String(u).endsWith("getMe")) return Response.json({ ok: true, result: { username: "b" } });
        calls.push(String(JSON.parse(String(init!.body)).text));
        return Response.json({ ok: true, result: { message_id: 1 } });
      }) as typeof fetch;
      return { fetchImpl, calls };
    };
    const posts = (sl: ReturnType<typeof fakeSlack>) => sl.calls.filter((c) => c.method === "chat.postMessage").map((c) => c.body!);
    beforeEach(async () => {
      const sl = fakeSlack();
      await saveSlackToken(db, cfg, TOKEN, sl.fetchImpl);
      await saveSlackSettings(db, { channelId: "C0AAAAAA1", channelName: "tube-stats", enabled: true });
      await saveTelegramToken(db, cfg, TG_TOKEN, tgFake().fetchImpl);
      await saveTelegramSettings(db, { chatId: "4242", chatTitle: "x", hour: 9, minAmount: 30, enabled: true });
    });

    it("a month that failed in Slack on the 1st goes out at the next day's tick; Telegram, already sent, does not repeat; it stands out with a header", async () => {
      const oct1 = new Date("2026-10-01T10:00:00Z"), oct2 = new Date("2026-10-02T10:00:00Z");
      // the 1st: Slack refuses the month (the day goes), Telegram sends both
      let refuse = true;
      const flaky = fakeSlack({ "chat.postMessage": () => Response.json({ ok: true, ts: "1" }) });
      const failing = (async (u: URL | string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? "{}"));
        if (refuse && body.blocks) return Response.json({ ok: false, error: "msg_too_long" });
        return flaky.fetchImpl(u, init);
      }) as typeof fetch;
      const tg = tgFake();
      expect((await digestTick(db, cfg, tg.fetchImpl, oct1)).status).toBe("ok");
      expect(tg.calls.some((t) => t.includes("TubeStat · сентябрь 2026"))).toBe(true);
      expect((await slackTick(db, cfg, failing, oct1)).status).toBe("failed");
      expect((await slackLastRuns(db)).find((r) => r.kind === "month")).toMatchObject({ status: "failed", period: "2026-09-30", error: expect.stringContaining("msg_too_long") });
      // the 2nd: only the month is owed in Slack; Telegram owes nothing more than the day
      refuse = false;
      const before = posts(flaky).length;
      expect((await slackTick(db, cfg, failing, oct2)).status).toBe("ok");
      const sent = posts(flaky).slice(before);
      const month = sent.filter((p) => String(p.text).includes("сентябрь 2026") || p.blocks);
      expect(month[0].blocks).toEqual([{ type: "header", text: { type: "plain_text", text: "📆 Итоги месяца · сентябрь 2026", emoji: true } }, { type: "section", text: { type: "mrkdwn", text: month[0].text } }]);
      expect((await db.appSetting.findUniqueOrThrow({ where: { key: "slack_monthly_sent" } })).value).toBe("2026-09-30");
      const tg2 = tgFake();
      await digestTick(db, cfg, tg2.fetchImpl, oct2);
      expect(tg2.calls.some((t) => t.includes("сентябрь 2026"))).toBe(false);
      // sent now: no more catching up
      expect((await slackTick(db, cfg, failing, new Date("2026-10-02T11:00:00Z"))).skipped).toContain("уже отправлена");
    });

    it("an old failed month is not caught up after a week; a bot connected after the 1st gets no old report", async () => {
      await db.ingestRun.create({ data: { source: "slack", job: "digest:month", dateFrom: D("2026-09-01"), dateTo: D("2026-09-30"), status: "running" } });
      const sl = fakeSlack();
      await slackTick(db, cfg, sl.fetchImpl, new Date("2026-10-07T10:00:00Z")); // 6 days after: still caught up (a run stuck «running» counts)
      expect(posts(sl).some((p) => p.blocks)).toBe(true);
      await db.appSetting.deleteMany({ where: { key: "slack_monthly_sent" } });
      await db.ingestRun.updateMany({ where: { job: "digest:month" }, data: { status: "failed" } });
      const late = fakeSlack();
      await slackTick(db, cfg, late.fetchImpl, new Date("2026-10-09T10:00:00Z")); // 8 days after: too late
      expect(posts(late).some((p) => p.blocks)).toBe(false);
      await db.ingestRun.deleteMany({ where: { job: "digest:month" } });
      const fresh = fakeSlack();
      await slackTick(db, cfg, fresh.fetchImpl, new Date("2026-10-03T10:00:00Z")); // never tried: nothing old is sent
      expect(posts(fresh).some((p) => p.blocks)).toBe(false);
    });

    it("the same text as Telegram for the day, the week and the month, in Slack mrkdwn; the daily digest has no header", async () => {
      const now = new Date("2026-10-01T10:00:00Z"), sl = fakeSlack();
      for (const [kind, end] of [["day", "2026-09-30"], ["week", "2026-09-27"], ["month", "2026-09-30"]] as const) {
        const before = posts(sl).length;
        await sendSlackNow(db, cfg, sl.fetchImpl, now, kind);
        const got = posts(sl).slice(before);
        const tgTexts = (await digestText(db, cfg, end, 30, now, undefined, kind)).flatMap((x) => splitSlack(digestToSlack(x)));
        expect(got.map((p) => p.text)).toEqual(tgTexts);
        expect(Boolean(got[0].blocks)).toBe(kind !== "day");
      }
      expect((posts(sl).find((p) => p.blocks && String((p.blocks as { text: { text: string } }[])[0].text.text).startsWith("📅"))!.blocks as { text: { text: string } }[])[0].text.text).toBe("📅 Итоги недели · 21–27 сентября");
    });

    it("Slack's rate limit: waits as Retry-After says and posts; still limited after the retries — a clear error", async () => {
      let n = 0;
      const limited = fakeSlack({ "chat.postMessage": () => (n++ < 2 ? new Response("", { status: 429, headers: { "Retry-After": "3" } }) : Response.json({ ok: true, ts: "1" })) });
      await sendSlackNow(db, cfg, limited.fetchImpl, new Date("2026-09-22T10:00:00Z"), "day");
      expect(limited.calls.filter((c) => c.method === "chat.postMessage").length).toBeGreaterThanOrEqual(3);
      const always = fakeSlack({ "chat.postMessage": () => new Response(JSON.stringify({ ok: false, error: "ratelimited" }), { status: 429 }) });
      await expect(sendSlackNow(db, cfg, always.fetchImpl, new Date("2026-09-22T10:00:00Z"), "day")).rejects.toThrow(/Slack просит подождать/);
    });
  });
});

describe("splitSlack", () => {
  it("keeps a short message whole; a long one goes in parts between lines, a table cut in two is closed and reopened", () => {
    expect(splitSlack("a\nb", 10)).toEqual(["a\nb"]);
    const table = ["*Бандлы*", "```", ...Array.from({ length: 30 }, (_, i) => `row ${String(i).padStart(2, "0")} $100`), "```", "end"].join("\n");
    const parts = splitSlack(table, 120);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((p) => p.length <= 120)).toBe(true);
    expect(parts.every((p) => ((p.match(/```/g) ?? []).length % 2) === 0)).toBe(true); // every part has whole code blocks
    expect(parts.join("\n").replace(/\n```\n```/g, "")).toBe(table);
  });
});
