import { and, eq } from "drizzle-orm";
import { auth } from "@/auth";
import { isBackendEnabled } from "@/lib/backend";
import { requirePerson } from "@/lib/network/server";
import { withActor } from "@/lib/db/context";
import { communities, personCommunityMemberships } from "@/lib/db/network-schema";
import { callBobForMember } from "@/lib/bob/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  const origin = process.env.COLLAB_BOB_ORIGIN;
  if (!origin) return new Response("Connection unavailable", { status: 503 });
  const redirect = (success: boolean) => new Response(null, { status: 303, headers: { Location: new URL("/bob?connection=" + (success ? "success" : "error"), origin).href, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
  try {
    if (!isBackendEnabled()) return redirect(false);
    const session = await auth();
    if (!session?.user?.id?.startsWith("google:")) return redirect(false);
    const { db, person } = await requirePerson();
    const membership = await withActor(db, person.id, tx => tx.select({ id: communities.id })
      .from(personCommunityMemberships).innerJoin(communities, eq(communities.id, personCommunityMemberships.communityId))
      .where(and(eq(personCommunityMemberships.personId, person.id), eq(personCommunityMemberships.communityId, "sbra"), eq(personCommunityMemberships.status, "active"), eq(communities.status, "active"))).limit(1));
    if (!membership.length) return redirect(false);
    const params = new URL(request.url).searchParams, code = params.get("code"), state = params.get("state");
    if (!code || code.length > 4096 || !state || !/^[A-Za-z0-9_-]{43}$/.test(state)) return redirect(false);
    const response = await callBobForMember(person.id, "tools/microsoft/complete", "POST", { body: JSON.stringify({ code, state }), signal: request.signal });
    return redirect(response.ok);
  } catch { return redirect(false); }
}

