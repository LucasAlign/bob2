import { createHash } from "node:crypto";

export type ApprovedDraft = { jobId: string; kind: "need" | "offer"; title: string; detail: string; geography: string };

/** Parse an explicit human-confirmed draft, not a model-generated command.
 * Reject unknown fields so a caller cannot smuggle publication, organization,
 * community, or identity parameters into this constrained action. */
export function approvedDraft(input: unknown): ApprovedDraft | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const data = input as Record<string, unknown>;
  if (Object.keys(data).some(key => !["jobId", "confirmed", "kind", "title", "detail", "geography"].includes(key)) ||
      data.confirmed !== true || typeof data.jobId !== "string" || !/^[0-9a-f-]{36}$/i.test(data.jobId) ||
      (data.kind !== "need" && data.kind !== "offer") ||
      typeof data.title !== "string" || !data.title.trim() || data.title.length > 200 ||
      typeof data.detail !== "string" || !data.detail.trim() || data.detail.length > 5000 ||
      typeof data.geography !== "string" || data.geography.length > 500) return null;
  return { jobId: data.jobId, kind: data.kind, title: data.title.trim(), detail: data.detail.trim(), geography: data.geography.trim() };
}

export function privateDraftId(personId: string, jobId: string) {
  return "bob-" + createHash("sha256").update(JSON.stringify([personId, jobId])).digest("hex").slice(0, 48);
}

