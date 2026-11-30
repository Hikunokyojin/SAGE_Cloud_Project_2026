import { describe, it, expect } from "vitest";
import { parseFeedback, participantFrom } from "./feedback";

const token = (payload: object) => `h.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.s`;

describe("RT1 pilot feedback", () => {
  it("accepts a yes/no judgement with an optional short comment", () => {
    expect(parseFeedback({ correct: true })).toEqual({ correct: true });
    expect(parseFeedback({ correct: false, comment: "  wrong category " })).toEqual({ correct: false, comment: "wrong category" });
  });

  it("rejects anything that is not a clear judgement", () => {
    expect(() => parseFeedback({})).toThrow();
    expect(() => parseFeedback({ correct: "yes" })).toThrow();
    expect(() => parseFeedback({ correct: true, comment: "x".repeat(1001) })).toThrow();
  });

  it("identifies the participant by a one-way hash of the token's subject, never the email", () => {
    const id = participantFrom(token({ sub: "abc-123", email: "someone@example.com" }));
    expect(id).toMatch(/^[0-9a-f]{16}$/);
    expect(id).toBe(participantFrom(`Bearer ${token({ sub: "abc-123" })}`));
    expect(id).not.toBe(participantFrom(token({ sub: "other" })));
  });

  it("gives no participant without a token, so feedback outside the signed-in pilot is refused", () => {
    expect(participantFrom(undefined)).toBeUndefined();
    expect(participantFrom("garbage")).toBeUndefined();
    expect(participantFrom(token({ email: "no-sub@example.com" }))).toBeUndefined();
  });
});
