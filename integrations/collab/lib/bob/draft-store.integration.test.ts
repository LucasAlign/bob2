import assert from "node:assert/strict";
import test from "node:test";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { eq } from "drizzle-orm";
import * as schema from "../db/schema";
import { withActor } from "../db/context";
import { resolvePerson } from "../network/repository";
import { approvedDraft, privateDraftId } from "./actions";
import { savePrivateDraft } from "./draft-store";

const url = process.env.COLLAB_TEST_DATABASE_URL;

test("Bob member-approved draft: real Postgres actor isolation, private visibility and idempotency", { skip: !url }, async () => {
  const target = new URL(url!);
  assert.ok(["localhost", "127.0.0.1"].includes(target.hostname));
  assert.equal(target.pathname, "/collab_test");
  const admin = postgres(url!, { max: 1 });
  let client: ReturnType<typeof postgres> | undefined;
  try {
    await migrate(drizzle(admin), { migrationsFolder: "./drizzle/network" });
    await admin`do $$ begin
      if not exists (select from pg_roles where rolname = 'collab_runtime') then
        create role collab_runtime login password 'test-runtime-only' nosuperuser nobypassrls;
      end if;
    end $$`;
    await admin`grant usage on schema public to collab_runtime`;
    await admin`grant select, insert, update, delete on all tables in schema public to collab_runtime`;
    target.username = "collab_runtime"; target.password = "test-runtime-only";
    client = postgres(target.toString(), { max: 4 });
    const db = drizzle(client, { schema }), adminDb = drizzle(admin, { schema });
    const author = await resolvePerson(db, { provider: "google", subject: "bob-draft-author" }, "Bob draft author");
    const peer = await resolvePerson(db, { provider: "google", subject: "bob-draft-peer" }, "Bob draft peer");
    const outsider = await resolvePerson(db, { provider: "google", subject: "bob-draft-outsider" }, "Bob draft outsider");
    await adminDb.insert(schema.networks).values({ id: "bob-draft-net", slug: "bob-draft-net", name: "Bob draft network" }).onConflictDoNothing();
    await adminDb.insert(schema.organizations).values({ id: "bob-draft-org", name: "Bob draft test operator", kind: "association" }).onConflictDoNothing();
    await adminDb.insert(schema.communities).values({ id: "sbra", networkId: "bob-draft-net", operatorId: "bob-draft-org", slug: "sbra", name: "SBRA", shortName: "SBRA", kind: "organizational", status: "active" }).onConflictDoNothing();
    await adminDb.insert(schema.personCommunityMemberships).values([
      { personId: author.id, communityId: "sbra", status: "active" },
      { personId: peer.id, communityId: "sbra", status: "active" },
    ]).onConflictDoNothing();
    const data = approvedDraft({ jobId: "22222222-2222-4222-8222-222222222222", confirmed: true, kind: "need", title: "Reviewed private request", detail: "Test only", geography: "" });
    assert.ok(data);
    assert.equal(await savePrivateDraft(db, outsider.id, data), null);
    const first = await savePrivateDraft(db, author.id, data);
    assert.deepEqual(first, { id: privateDraftId(author.id, data.jobId), visibility: "private", created: true });
    assert.deepEqual(await savePrivateDraft(db, author.id, data), { ...first, created: false });
    assert.equal(await savePrivateDraft(db, author.id, { ...data, detail: "Different retry" }), null);
    const authorRows = await withActor(db, author.id, tx => tx.select().from(schema.opportunities).where(eq(schema.opportunities.id, first!.id)));
    const peerRows = await withActor(db, peer.id, tx => tx.select().from(schema.opportunities).where(eq(schema.opportunities.id, first!.id)));
    assert.equal(authorRows.length, 1);
    assert.equal(authorRows[0].organizationId, null);
    assert.equal(peerRows.length, 0);
  } finally { if (client) await client.end(); await admin.end(); }
});

