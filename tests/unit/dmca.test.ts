import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { dmcaBlock, type DigestData } from "@/lib/digest";
import robots from "@/app/robots";
import { proxy } from "@/proxy";
import { dmcaAlert, dmcaNo, parseUrls, pickDomain } from "@/server/services/dmca";

describe("DMCA form helpers", () => {
  const domains = ["hentaismile.com", "javmix.com"];
  it("preselects the site: ?site= first, else the Referer, www and subdomains included; a foreign site — none", () => {
    expect(pickDomain(domains, "JAVMIX.com", "https://hentaismile.com/video/1")).toBe("javmix.com");
    expect(pickDomain(domains, null, "https://www.hentaismile.com/video/1")).toBe("hentaismile.com");
    expect(pickDomain(domains, "", "https://m.javmix.com/")).toBe("javmix.com");
    expect(pickDomain(domains, "evil.com", "https://google.com/")).toBeNull();
    expect(pickDomain(domains, null, "not a url")).toBeNull();
  });
  it("reads URLs one per line (or spaces, commas), http(s) only, without duplicates", () => {
    expect(parseUrls("https://a.com/1\n https://a.com/1, http://b.com/x  \n")).toEqual({ urls: ["https://a.com/1", "http://b.com/x"], bad: [] });
    expect(parseUrls("ftp://a.com/x javascript:alert(1) a.com/x").bad).toEqual(["ftp://a.com/x", "javascript:alert(1)", "a.com/x"]);
  });
  it("numbers read DMCA-0042", () => expect(dmcaNo(42)).toBe("DMCA-0042"));
});

describe("DMCA in Telegram and Slack", () => {
  it("the alert names the notice, site, URLs (three, then a count), who, the deadline; public text is escaped", () => {
    const t = dmcaAlert({ number: 7, domain: "hentaismile.com", urls: ["https://hentaismile.com/1", "https://hentaismile.com/2", "https://hentaismile.com/3", "https://hentaismile.com/4"],
      email: "a@b.co", name: "<b>Bob</b>", company: "Studio & Co", description: "My film", files: 2 }, "https://xhubtraffic.com");
    expect(t).toContain("🚨 <b>DMCA DMCA-0007 · hentaismile.com</b>");
    expect(t).toContain("4 URL · &lt;b&gt;Bob&lt;/b&gt;, Studio &amp; Co · a@b.co · файлов 2");
    expect(t).toContain("• …ещё 1");
    expect(t).toContain("Ответить в течение 48 ч.");
    expect(t).toContain('<a href="https://xhubtraffic.com/complaints">Открыть жалобу</a>');
  });
  it("the digest block: new for the report's days, waiting, in progress, overdue first; none without notices", () => {
    const d = { kind: "day", dmca: { fresh: [{ number: 3, domain: "javmix.com", urls: 2 }], newOpen: 1, inProgress: 2, overdue: [{ number: 1, domain: "a<b.com", hours: 60 }], slaH: 48 } } as unknown as DigestData;
    expect(dmcaBlock(d, "https://x.test")).toBe([
      "⚖️ <b>DMCA</b> · новых за сутки: 1 · ждут: 1 · в работе: 2",
      "🔥 Просрочено (больше 48 ч): DMCA-0001 a&lt;b.com — 60 ч",
      "Новые: DMCA-0003 javmix.com (2 URL)",
      '<a href="https://x.test/complaints">Жалобы DMCA</a>',
    ].join("\n"));
    expect(dmcaBlock({ ...d, dmca: null } as DigestData)).toBeNull();
    expect(dmcaBlock({ ...d, dmca: { fresh: [], newOpen: 0, inProgress: 0, overdue: [], slaH: 48 } } as DigestData)).toBeNull();
    expect(dmcaBlock({ ...d, kind: "month" } as DigestData)).toContain("новых за месяц: 1");
  });
});

describe("the public domain: the analytics is not shown to visitors", () => {
  const req = (path: string, cookie = false) => new NextRequest(new URL(path, "https://xhubtraffic.com"), { headers: cookie ? { cookie: "ts_session=x" } : {} });
  const status = (r: Response) => r.status;
  it("the landing, the DMCA form and the admin sign-in are open; any app page without a session is a 404, not a login redirect", () => {
    for (const p of ["/", "/dmca", "/dmca?site=a.com", "/login/admin", "/api/health", "/api/leads", "/robots.txt", "/brand/xhub-mark.png", "/icon.png", "/api/site-icon/japan-whores.com"]) expect(proxy(req(p)).headers.get("x-middleware-next")).toBe("1");
    for (const p of ["/overview", "/finance", "/complaints", "/login", "/settings/integrations"]) {
      const r = proxy(req(p));
      expect(status(r)).toBe(404);
      expect(r.headers.get("location")).toBeNull();
    }
    expect(status(proxy(req("/api/export/month")))).toBe(401);
    expect(proxy(req("/api/metrika/oauth/callback?code=1")).headers.get("location")).toContain("/login/admin?next=");
    expect(proxy(req("/finance", true)).headers.get("x-middleware-next")).toBe("1");
    expect(status(proxy(req("/leads")))).toBe(404); // the requests the landing brings are the team's
  });
  it("crawlers are let onto the landing and the DMCA form only", () => {
    expect(robots()).toEqual({ rules: [{ userAgent: "*", allow: ["/$", "/dmca"], disallow: "/" }] });
  });
});
