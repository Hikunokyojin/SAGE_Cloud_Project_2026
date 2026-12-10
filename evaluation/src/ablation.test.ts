import { describe, it, expect, vi } from "vitest";
import { withoutReviewer, withoutRenegotiation, llmNegotiator, memoIntent, factSheetExplainer } from "./ablation";

const comp = (status: "pass" | "fail", serviceId = "s1") => ({
  requestId: "r",
  chosen: { service: { serviceId, capability: "email" }, score: 0.9, reason: "" },
  alternatives: [],
  iteration: 1,
  scoreBreakdown: { constraintStatus: status },
});
const base = () => ({
  reviewer: vi.fn(async (i: any) => ({ requestId: i.requestId, decisionId: "d", approved: false, violations: [{ constraint: "price" }], iteration: 1, composition: i.composition, escalated: false })),
  negotiator: vi.fn(async (i: any) => comp("pass", "real")),
  intent: vi.fn(async (i: any) => ({ requestId: i.requestId, capability: "email", constraints: [] })),
  explainer: vi.fn(async () => ({ explanation: "model text" })),
  explainEscalation: vi.fn(async () => ({ explanation: "model text" })),
});

describe("T4.3 ablations on the 160 cases", () => {
  it("(B) without Reviewer trusts the Negotiator's own check and never calls the Reviewer", async () => {
    const b = base();
    const inv = withoutReviewer(b as any);
    expect((await inv.reviewer({ requestId: "r", composition: comp("pass") } as any)).approved).toBe(true);
    const failed = await inv.reviewer({ requestId: "r", composition: comp("fail") } as any);
    expect(failed).toMatchObject({ approved: false, escalated: true });
    expect(b.reviewer).not.toHaveBeenCalled();
  });

  it("(C) without re-negotiation escalates on the first rejection", async () => {
    const inv = withoutRenegotiation(base() as any);
    expect(await inv.reviewer({ requestId: "r", composition: comp("pass") } as any)).toMatchObject({ approved: false, escalated: true });
  });

  it("(D) lets the model pick a single service, keeping the real Negotiator for chains", async () => {
    const b = base();
    const pick = vi.fn(async () => "s2");
    const inv = llmNegotiator(b as any, pick);
    const candidates = [{ serviceId: "s1", capability: "email" }, { serviceId: "s2", capability: "email" }];
    const out = await inv.negotiator({ requestId: "r", candidates, constraints: [], iteration: 1 } as any);
    expect(out.chosen.service.serviceId).toBe("s2");
    expect(out.alternatives.map((a: any) => a.service.serviceId)).toEqual(["s1"]);
    await expect(llmNegotiator(b as any, async () => "nope").negotiator({ requestId: "r", candidates, constraints: [], iteration: 1 } as any)).rejects.toThrow();
    await inv.negotiator({ requestId: "r", candidates, constraints: [], iteration: 1, steps: [{}] } as any);
    expect(b.negotiator).toHaveBeenCalledTimes(1);
  });

  it("parses each request once and reuses it for every condition, under the new request id", async () => {
    const b = base();
    const store: Record<string, unknown> = {};
    const inv = memoIntent(b as any, store);
    await inv.intent({ requestId: "a", rawInput: "send email" } as any);
    const again = await inv.intent({ requestId: "b", rawInput: "send email" } as any);
    expect(b.intent).toHaveBeenCalledTimes(1);
    expect(again.requestId).toBe("b");
  });

  it("uses the fact sheet instead of model-written explanations (scoring looks only at the outcome)", async () => {
    const b = base();
    const inv = factSheetExplainer(b as any);
    const out = await inv.explainer({ requestId: "r", composition: comp("pass") } as any);
    expect(out.chosen.service.serviceId).toBe("s1");
    expect(out.explanationSource).toBe("facts");
    await inv.explainEscalation({ requestId: "r", constraints: [], attempts: [] } as any);
    expect(b.explainer).not.toHaveBeenCalled();
    expect(b.explainEscalation).not.toHaveBeenCalled();
  });
});
