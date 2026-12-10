// T4.3 ablations on the 160 labelled cases. Each condition is the real pipeline
// (runPipeline) with one part changed, so every condition is scored by the same rules
// as the repeat runs (repeat.ts judge):
//   A  Full SAGE
//   B  without Reviewer: the Negotiator's own constraint check is trusted
//   C  without re-negotiation: the first Reviewer rejection escalates
//   D  model-based Negotiator: the language model picks the service (single-step requests)
// To fit the free model quota, each request is parsed once and that parse is reused by
// every condition (the conditions differ only after parsing), and explanations use the
// fact sheet: scoring looks only at the outcome and the chosen services.
// E (no scoped payloads) and F (no provenance) are not re-run here: F is identical to A
// in outcome by construction, and E needs the whole catalogue in every prompt, which the
// free tier cannot carry. Both are reported from the earlier suite.
import type { AgentInvoker } from "@sage/conductor/src/pipeline";

type Inv = AgentInvoker;

export function withoutReviewer(base: Inv): Inv {
  return {
    ...base,
    reviewer: async (input) => {
      const approved = (input.composition as any).scoreBreakdown?.constraintStatus !== "fail";
      return {
        requestId: input.requestId,
        decisionId: input.decisionId ?? "",
        approved,
        violations: [],
        iteration: input.composition.iteration,
        composition: input.composition,
        escalated: !approved,
      };
    },
  };
}

export function withoutRenegotiation(base: Inv): Inv {
  return {
    ...base,
    reviewer: async (input) => {
      const r = await base.reviewer(input);
      return r.approved ? r : { ...r, escalated: true };
    },
  };
}

export function llmNegotiator(base: Inv, pick: (candidates: any[], constraints: unknown) => Promise<string | undefined>): Inv {
  return {
    ...base,
    negotiator: async (input) => {
      if (input.steps?.length) return base.negotiator(input);
      const id = await pick(input.candidates, input.constraints);
      const service = input.candidates.find((c: any) => c.serviceId === id);
      if (!service) throw new Error(`The model picked no listed service (${id ?? "none"}).`);
      return {
        requestId: input.requestId,
        chosen: { service, score: 0, reason: "selected by the model (ablation D)" },
        alternatives: input.candidates.filter((c: any) => c.serviceId !== id).map((c: any) => ({ service: c, score: 0, reason: "not selected" })),
        iteration: input.iteration,
        scoreBreakdown: {
          requestId: input.requestId,
          candidateId: service.serviceId,
          dimensions: {},
          weights: {},
          totalScore: 0,
          constraintStatus: "pass",
          violatedConstraints: [],
        },
      } as any;
    },
  };
}

export function memoIntent(base: Inv, store: Record<string, unknown>): Inv {
  return {
    ...base,
    intent: async (input) => {
      if (!store[input.rawInput]) store[input.rawInput] = await base.intent(input);
      return { ...(store[input.rawInput] as any), requestId: input.requestId };
    },
  };
}

export function factSheetExplainer(base: Inv): Inv {
  return {
    ...base,
    explainer: async (input) => ({ ...input.composition, explanation: "(fact sheet: ablation run)", explanationSource: "facts" }),
    explainEscalation: async (input) => ({ requestId: input.requestId, explanation: "(fact sheet: ablation run)", attemptedOptions: [], explanationSource: "facts" }),
  };
}
