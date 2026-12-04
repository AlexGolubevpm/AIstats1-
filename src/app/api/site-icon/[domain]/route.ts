// The icon of one of the network's sites, for the landing (ADR 0025). Only the sites the landing shows are served;
// the server fetches the favicon itself (services/landing.ts) — a visitor's browser never calls the sites.
import { cachedLandingData } from "@/server/queries/landing";
import { siteIcon } from "@/server/services/landing";

export const dynamic = "force-dynamic";

export async function GET(_: Request, ctx: { params: Promise<{ domain: string }> }) {
  const domain = decodeURIComponent((await ctx.params).domain).toLowerCase();
  const d = await cachedLandingData();
  if (!d.sites.some((s) => s.domain === domain)) return new Response(null, { status: 404 });
  const icon = await siteIcon(domain);
  if (!icon) return new Response(null, { status: 404, headers: { "cache-control": "public, max-age=3600" } });
  return new Response(icon.body as BodyInit, { headers: { "content-type": icon.type, "cache-control": "public, max-age=86400", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'" } });
}
