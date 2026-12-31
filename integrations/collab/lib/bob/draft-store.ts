import { and, eq } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type * as fullSchema from "../db/schema";
import { withActor } from "../db/context";
import { communities, personCommunityMemberships, opportunities } from "../db/network-schema";
import { privateDraftId, type ApprovedDraft } from "./actions";

type Database = PostgresJsDatabase<typeof fullSchema>;

/** One idempotent, private, human-approved opportunity per completed Bob job.
 * Caller must already have verified the signed owned completed job and paid
 * entitlement; membership and RLS are checked again inside the write txn. */
export async function savePrivateDraft(db: Database, personId: string, data: ApprovedDraft) {
  const id = privateDraftId(personId, data.jobId);
  const draft = { id, communityId: "sbra", authorId: personId, kind: data.kind, title: data.title, detail: data.detail, geography: data.geography, visibility: "private", status: "open" };
  return withActor(db, personId, async tx => {
    const [membership] = await tx.select({ id: communities.id }).from(personCommunityMemberships)
      .innerJoin(communities, eq(communities.id, personCommunityMemberships.communityId))
      .where(and(eq(personCommunityMemberships.personId, personId), eq(personCommunityMemberships.communityId, "sbra"),
        eq(personCommunityMemberships.status, "active"), eq(communities.status, "active"))).limit(1);
    if (!membership) return null;
    const inserted = await tx.insert(opportunities).values(draft).onConflictDoNothing({ target: opportunities.id }).returning({ id: opportunities.id, visibility: opportunities.visibility });
    if (inserted.length) return { ...inserted[0], created: true };
    const [existing] = await tx.select({ id: opportunities.id, visibility: opportunities.visibility, kind: opportunities.kind, title: opportunities.title, detail: opportunities.detail, geography: opportunities.geography }).from(opportunities).where(and(eq(opportunities.id, id), eq(opportunities.authorId, personId), eq(opportunities.communityId, "sbra"))).limit(1);
    return existing && existing.kind === draft.kind && existing.title === draft.title && existing.detail === draft.detail && existing.geography === draft.geography ? { id: existing.id, visibility: existing.visibility, created: false } : null;
  });
}

