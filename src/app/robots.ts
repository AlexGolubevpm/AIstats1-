// The landing and the DMCA form are for everyone; nothing else on the domain is for crawlers.
import type { MetadataRoute } from "next";

export default function robots(): MetadataRoute.Robots {
  return { rules: [{ userAgent: "*", allow: ["/$", "/dmca"], disallow: "/" }] };
}
