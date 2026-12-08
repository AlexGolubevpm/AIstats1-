// API V2 sends the report filters as POST form fields (ADR 0027). A fake ADOK reads them from one URL:
// the endpoint with the form fields appended to its query.
export function asgUrl(input: URL | string, init?: RequestInit): URL {
  const u = new URL(String(input));
  if (init?.body != null) for (const [k, v] of new URLSearchParams(String(init.body))) u.searchParams.append(k, v);
  return u;
}
