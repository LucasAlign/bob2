import { and, eq } from "drizzle-orm";
import { auth } from "@/auth";
import { isBackendEnabled } from "@/lib/backend";
import { requirePerson } from "@/lib/network/server";
import { withActor } from "@/lib/db/context";
import { communities, personCommunityMemberships, opportunities } from "@/lib/db/network-schema";
import { allowedMemberPath, callBobForMember } from "@/lib/bob/client";
import { approvedDraft, privateDraftId } from "@/lib/bob/actions";
import { loadDirectory } from "@/app/network-actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type RouteContext = { params: Promise<{ path: string[] }> };
const error = (status: number, code: string, message: string) =>
  Response.json({ error: { code, message } }, { status, headers: { "Cache-Control": "no-store" } });

async function readJsonBody(request: Request): Promise<string> {
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json") throw new Error("CONTENT_TYPE");
  if (Number(request.headers.get("content-length")) > 80_000) throw new Error("BODY_TOO_LARGE");
  const reader = request.body?.getReader();
  if (!reader) throw new Error("CONTENT_TYPE");
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 80_000) { await reader.cancel(); throw new Error("BODY_TOO_LARGE"); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(chunks).toString("utf8");
}

async function route(request: Request, context: RouteContext) {
  if (!isBackendEnabled()) return error(503, "LIVE_BACKEND_REQUIRED", "Bob is unavailable in seed/demo mode.");
  const { path } = await context.params;
  const directoryContext = request.method === "GET" && path.join("/") === "context/directory";
  const createDraft = request.method === "POST" && path.join("/") === "actions/opportunity";
  const allowed = allowedMemberPath(request.method, path);
  if (!allowed && !directoryContext && !createDraft) return error(404, "NOT_FOUND", "Unknown Bob member API route.");
  if (request.method !== "GET") {
    const trustedOrigin = process.env.COLLAB_BOB_ORIGIN;
    if (!trustedOrigin || request.headers.get("origin") !== trustedOrigin) return error(403, "ORIGIN_REJECTED", "Invalid request origin.");
  }

  // The public proxy uses Auth.js and Collab's canonical identity module, not
  // a person ID, tenant, subscription, role, or credit limit from the client.
  const session = await auth().catch(() => null);
  if (!session?.user?.id || !session.user.id.startsWith("google:")) return error(401, "SIGN_IN_REQUIRED", "Sign in to use Bob.");
  try {
    const { db, person } = await requirePerson();
    const membership = await withActor(db, person.id, tx => tx.select({ id: communities.id })
      .from(personCommunityMemberships).innerJoin(communities, eq(communities.id, personCommunityMemberships.communityId))
      .where(and(eq(personCommunityMemberships.personId, person.id), eq(personCommunityMemberships.communityId, "sbra"),
        eq(personCommunityMemberships.status, "active"), eq(communities.status, "active"))).limit(1));
    if (!membership.length) return error(403, "SBRA_MEMBERSHIP_REQUIRED", "An active SBRA membership is required.");

    // Narrow action broker: a member reviews and explicitly saves one private
    // opportunity per completed Bob job. No publish, org impersonation, arbitrary
    // parameters or model-issued credentials. RLS enforces author membership.
    if (createDraft) {
      let payload: unknown;
      try { payload = JSON.parse(await readJsonBody(request)); }
      catch (e) { return error((e as Error).message === "BODY_TOO_LARGE" ? 413 : 400, "INVALID_DRAFT", "Invalid draft request."); }
      const data = approvedDraft(payload);
      if (!data) return error(400, "INVALID_DRAFT", "Review a valid request or offer before saving.");
      const [access, source] = await Promise.all([callBobForMember(person.id, "me", "GET", { signal: request.signal }), callBobForMember(person.id, "jobs/" + data.jobId, "GET", { signal: request.signal })]);
      if (!access.ok || !source.ok) return error(403, "ACTION_UNAVAILABLE", "That Bob job is not available to your account.");
      const [entitlement, job] = await Promise.all([access.json(), source.json()]);
      if (!entitlement.usage?.active || job.status !== "completed" || !job.result) return error(403, "ACTION_UNAVAILABLE", "An active subscription and completed Bob job are required.");
      const id = privateDraftId(person.id, data.jobId);
      const draft = { id, communityId: "sbra", authorId: person.id, kind: data.kind, title: data.title, detail: data.detail, geography: data.geography, visibility: "private", status: "open" };
      const saved = await withActor(db, person.id, async tx => {
        const inserted = await tx.insert(opportunities).values(draft).onConflictDoNothing({ target: opportunities.id }).returning({ id: opportunities.id, visibility: opportunities.visibility });
        if (inserted.length) return { ...inserted[0], created: true };
        const [existing] = await tx.select({ id: opportunities.id, visibility: opportunities.visibility, kind: opportunities.kind, title: opportunities.title, detail: opportunities.detail, geography: opportunities.geography }).from(opportunities).where(and(eq(opportunities.id, id), eq(opportunities.authorId, person.id), eq(opportunities.communityId, "sbra"))).limit(1);
        return existing && existing.kind === draft.kind && existing.title === draft.title && existing.detail === draft.detail && existing.geography === draft.geography ? { id: existing.id, visibility: existing.visibility, created: false } : null;
      });
      if (!saved) return error(409, "DRAFT_ALREADY_EXISTS", "A draft from this Bob job already exists. Edit it in Collab.");
      return Response.json(saved, { status: saved.created ? 201 : 200, headers: { "Cache-Control": "no-store" } });
    }

    // This is a bounded, member-requested snapshot of the exact existing
    // directory surface, not arbitrary SQL, CRM, person data or admin access.
    if (directoryContext) {
      const access = await callBobForMember(person.id, "me", "GET", { signal: request.signal });
      if (!access.ok) return error(502, "BOB_UNAVAILABLE", "Bob could not verify access.");
      const entitlement = await access.json();
      if (!entitlement.usage?.active) return error(403, "ENTITLEMENT_REQUIRED", "An active SBRA subscription is required.");
      const directory = await loadDirectory("sbra");
      const query = (new URL(request.url).searchParams.get("q") || "").trim().toLowerCase().slice(0,120);
      const organizations = directory.organizations.filter(org => !query || [org.name,org.kind,org.description,org.serviceAreas,org.localOffer].some(v => String(v ?? "").toLowerCase().includes(query))).slice(0,15).map(org => ({
        name: String(org.name).slice(0,120), kind: String(org.kind).slice(0,60), description: String(org.description ?? "").slice(0,180),
        serviceAreas: String(org.serviceAreas ?? "").slice(0,100), localOffer: String(org.localOffer ?? "").slice(0,100)
      }));
      return Response.json({ organizations, scope: "First page of authorized SBRA member directory; at most 15 matching entries; not comprehensive.", capturedAt: new Date().toISOString() }, { headers: { "Cache-Control": "no-store" } });
    }

    // Bob independently gates all AI work on a signed, currently active paid
    // entitlement. This route never creates or renews one from membership alone.
    if (!allowed) return error(404, "NOT_FOUND", "Unknown Bob member API route.");
    const acceptsStream = request.headers.get("accept") === "text/event-stream" && /\/events$/.test(allowed);
    const bodyRequired = request.method === "PATCH" || (request.method === "POST" && !/\/(cancel|run)$/.test(allowed));
    let body: string | undefined;
    if (bodyRequired) {
      try { body = await readJsonBody(request); }
      catch (e) { return error((e as Error).message === "BODY_TOO_LARGE" ? 413 : 415, (e as Error).message, "Invalid JSON request body."); }
    }
    const response = await callBobForMember(person.id, allowed, request.method, {
      body, after: new URL(request.url).searchParams.get("after") ?? undefined, idempotencyKey: request.headers.get("idempotency-key") ?? undefined,
      stream: acceptsStream, signal: request.signal
    });
    return new Response(response.body, { status: response.status, headers: {
      "Content-Type": response.headers.get("content-type") ?? "application/json",
      "Cache-Control": "no-store", "X-Accel-Buffering": "no"
    } });
  } catch {
    return error(502, "BOB_UNAVAILABLE", "Bob could not be reached. Try again later.");
  }
}

export const GET = route;
export const POST = route;
export const PATCH = route;
export const DELETE = route;

