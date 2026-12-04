// GET /api/complaints/files/:id — an attachment of a DMCA notice, for the team only. Sent as a download with a
// safe name: public uploads never render inline on our domain.
import { cookies } from "next/headers";
import { SESSION_COOKIE, validateSession } from "@/server/auth";
import { db } from "@/server/db";
import { complaintFile } from "@/server/services/dmca";

export const dynamic = "force-dynamic";

export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await validateSession(db, (await cookies()).get(SESSION_COOKIE)?.value))) return Response.json({ error: "unauthorized" }, { status: 401 });
  const f = await complaintFile(db, (await params).id);
  if (!f) return Response.json({ error: "not found" }, { status: 404 });
  const name = f.name.replace(/[^\w.\- ]+/g, "_");
  return new Response(new Uint8Array(f.data), { headers: {
    "content-type": "application/octet-stream", "content-disposition": `attachment; filename="${name}"; filename*=UTF-8''${encodeURIComponent(f.name)}`,
    "x-content-type-options": "nosniff", "cache-control": "private, no-store",
  } });
}
