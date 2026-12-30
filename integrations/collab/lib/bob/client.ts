import "server-only";
import { createPrivateKey, randomUUID, sign } from "node:crypto";

/** Only Collab's trusted server holds the Ed25519 key. The browser never
 * receives the assertion, private key, provider credentials, or service URL. */
const TENANT = "sbra";
const idPattern = /^[A-Za-z0-9._:@-]{1,160}$/;
export type BobEntitlement = {
  active: boolean;
  periodStart: number;
  periodEnd: number;
  creditLimit: number;
  revision: number;
  validUntil: number;
};

function endpoint(path: string) {
  const base = new URL(process.env.BOB_BACKEND_URL || "");
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname);
  if (base.username || base.password || base.search || base.hash ||
      (base.protocol !== "https:" && !(base.protocol === "http:" && loopback && process.env.NODE_ENV !== "production"))) {
    throw new Error("Bob requires an HTTPS backend URL (HTTP loopback is development-only).");
  }
  return new URL("/v1/" + path, base);
}

function assertion(personId: string, service = false) {
  if (!idPattern.test(personId)) throw new Error("Invalid canonical person ID.");
  const privateKey = createPrivateKey((process.env.BOB_COLLAB_PRIVATE_KEY || "").replace(/\\n/g, "\n"));
  if (privateKey.asymmetricKeyType !== "ed25519") throw new Error("Bob requires an Ed25519 signing key.");
  const encode = (data: unknown) => Buffer.from(JSON.stringify(data)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const unsigned = encode({ alg: "EdDSA", typ: "JWT" }) + "." + encode({
    iss: "collab", aud: "bob", sub: personId, tenant: TENANT, kind: service ? "service" : "member",
    iat: now, exp: now + 120, jti: randomUUID(), ...(service ? { scope: "entitlements:write" } : {})
  });
  return unsigned + "." + sign(null, Buffer.from(unsigned), privateKey).toString("base64url");
}

/** Exact method/route allowlist; never proxy internal entitlement endpoints. */
export function allowedMemberPath(method: string, segments: string[]): string | null {
  if (!segments.length || segments.length > 4 || segments.some(segment => !idPattern.test(segment) || segment === "." || segment === "..")) return null;
  const path = segments.join("/");
  if (method === "GET" && /^(tools\/status|tools\/actions)$/.test(path)) return path;
  if (method === "POST" && /^tools\/((google|microsoft)\/(start|complete|disconnect)|actions\/(propose|approve|cancel)|(microsoft\/)?calendar\/upcoming|computer\/(open|observe|step|plan|close)|auth-browser\/(open|observe|member-step|assist-step|handoff|takeover|plan|close))$/.test(path)) return path;
  if (method === "GET" && /^(me|usage|agents|conversations|jobs|routines)$/.test(path)) return path;
  if (method === "POST" && /^(agents|conversations|routines)$/.test(path)) return path;
  if (method === "PATCH" && /^(agents|routines)\/[^/]+$/.test(path)) return path;
  if ((method === "GET" || method === "POST") && /^(agents\/[^/]+\/memory|conversations\/[^/]+\/(messages|files))$/.test(path)) return path;
  if (method === "DELETE" && /^(agents\/[^/]+\/memory\/[^/]+|conversations\/[^/]+(?:\/files\/[^/]+)?)$/.test(path)) return path;
  if (method === "GET" && /^jobs\/[^/]+(?:\/events)?$/.test(path)) return path;
  if (method === "POST" && /^(jobs\/[^/]+\/cancel|routines\/[^/]+\/run)$/.test(path)) return path;
  return null;
}

export async function callBobForMember(personId: string, path: string, method: string, options: {
  body?: string; after?: string; idempotencyKey?: string; stream?: boolean; signal?: AbortSignal;
} = {}) {
  const allowed = allowedMemberPath(method, path.split("/"));
  if (!allowed) throw new Error("Unknown Bob member API route.");
  const url = endpoint(allowed.split("/").map(encodeURIComponent).join("/"));
  if (options.after !== undefined) url.searchParams.set("after", options.after);
  const headers = new Headers({ Authorization: "Bearer " + assertion(personId) });
  if (options.body !== undefined) headers.set("Content-Type", "application/json");
  if (options.idempotencyKey) headers.set("Idempotency-Key", options.idempotencyKey);
  if (options.stream) headers.set("Accept", "text/event-stream");
  const timeout = AbortSignal.timeout(32_000);
  return fetch(url, { method, headers, body: options.body, cache: "no-store", redirect: "error",
    signal: options.signal ? AbortSignal.any([timeout, options.signal]) : timeout });
}

/** Call only from the paid-subscription source of truth or its scheduled lease
 * renewal worker after verifying the assigned paid seat and quantity. Active membership alone is NOT a paid entitlement.
 * Use durable monotonic revisions and stable monthly period boundaries. */
export async function syncBobEntitlement(personId: string, entitlement: BobEntitlement) {
  if (!idPattern.test(personId)) throw new Error("Invalid canonical person ID.");
  const response = await fetch(endpoint("internal/entitlements/" + encodeURIComponent(personId)), {
    method: "PUT", headers: { "Content-Type": "application/json", Authorization: "Bearer " + assertion("collab-billing", true) },
    body: JSON.stringify(entitlement), cache: "no-store", redirect: "error", signal: AbortSignal.timeout(12_000)
  });
  if (!response.ok) throw new Error("Bob entitlement synchronization failed (" + response.status + ").");
  return response.json();
}
