// RT1 pilot: a participant's judgement of an answer ("was this right?"), stored in the audit
// trail. The token was already verified by API Gateway's Cognito authorizer on /pilot/*;
// here it is only read for its subject, which is hashed so no email or account id is kept.
import { createHash } from "node:crypto";

export interface Feedback {
  correct: boolean;
  comment?: string;
}

export function parseFeedback(body: unknown): Feedback {
  const b = (body ?? {}) as Record<string, unknown>;
  if (typeof b.correct !== "boolean") throw new Error("correct must be true or false");
  const out: Feedback = { correct: b.correct };
  if (b.comment !== undefined) {
    if (typeof b.comment !== "string" || b.comment.length > 1000) throw new Error("comment must be text of at most 1000 characters");
    const c = b.comment.trim();
    if (c) out.comment = c;
  }
  return out;
}

export function participantFrom(authorization: string | undefined): string | undefined {
  if (!authorization) return undefined;
  const parts = authorization.replace(/^Bearer\s+/i, "").split(".");
  if (parts.length !== 3) return undefined;
  try {
    const sub = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")).sub;
    if (typeof sub !== "string" || !sub) return undefined;
    return createHash("sha256").update(`sage-pilot\n${sub}`).digest("hex").slice(0, 16);
  } catch {
    return undefined;
  }
}
