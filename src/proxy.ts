// Next 16 proxy (former middleware): pages and APIs need a session cookie. The session itself
// is validated against the database in the (app) layout and in route handlers.
// The domain is public (xhubtraffic.com): its root is the landing, /dmca the complaint form. The analytics
// is not advertised: without a session its pages answer 404 — the way in is /login/admin.
import { NextResponse, type NextRequest } from "next/server";

export const PUBLIC = ["/login/admin", "/dmca", "/api/dmca", "/api/leads", "/api/site-icon", "/robots.txt", "/brand", "/icon.png", "/api/health", "/api/mcp"]; // /brand, /icon.png: the logo files of the public pages
export const LOGIN = "/login/admin";

export function proxy(req: NextRequest) {
  const { pathname, search } = req.nextUrl;
  if (pathname === "/" || PUBLIC.some((p) => pathname === p || pathname.startsWith(`${p}/`))) return NextResponse.next();
  if (req.cookies.get("ts_session")) return NextResponse.next();
  // The Metrika OAuth callback is a browser navigation from Yandex: without a session it goes to the login page, not a JSON 401.
  if (pathname.startsWith("/api/") && !pathname.startsWith("/api/metrika/oauth/")) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (pathname.startsWith("/api/metrika/oauth/")) {
    const url = req.nextUrl.clone();
    url.pathname = LOGIN;
    url.search = `?next=${encodeURIComponent(pathname + search)}`;
    return NextResponse.redirect(url);
  }
  // Not the owner: the page does not exist, as far as a visitor can tell.
  return NextResponse.rewrite(new URL("/__not-found", req.url), { status: 404 });
}

// /api/dmca is left out: the complaint form uploads files, and the proxy would buffer the body (10 MB cap).
export const config = { matcher: ["/((?!_next|favicon.ico|api/dmca).*)"] };
