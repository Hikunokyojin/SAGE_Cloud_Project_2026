// ── Core Request/Intent Types ──────────────────────────────

export interface IntentConstraints {
  maxBudget?: number;
  minUptime?: number;
  maxLatencyMs?: number;
}

// The catalog's service categories (data/services.json `capability`). Intent maps
// each request onto one of these so Negotiator and Reviewer can reject candidates from
// the wrong category -- semantic retrieval alone returns near neighbours across
// categories. Must be updated when the dataset gains a new category.
export { CATALOGUE_REFERENCES, LIVE_CATALOGUE_REFERENCES, referencesFor } from "./catalogueReferences";
export type { CategoryReferences, Range } from "./catalogueReferences";

export const SERVICE_CATEGORIES = [
  "image-resizing", "video-transcoding", "speech-transcription", "object-storage",
  "content-delivery", "email-delivery", "messaging", "authentication", "payment-processing",
  "ml-inference", "embedding-generation", "product-analytics", "message-queue",
  "full-text-search", "document-generation", "compute", "geolocation",
  // Added with the real catalogue (T3.2).
  "database", "dns", "data-streaming", "secrets-management", "text-to-speech",
  "translation", "document-ocr", "image-analysis",
  "api-gateway", "workflow-orchestration", "monitoring", "text-analysis", "recommendations",
  "fraud-detection", "file-storage", "container-registry", "web-hosting", "data-query",
] as const;

export interface Intent {
  requestId: string;
  // Free-text description of what's needed; drives Broker's semantic search.
  capability: string;
  // Canonical catalog category (one of SERVICE_CATEGORIES), or undefined when the
  // request fits none -- in which case no category filter is applied.
  category?: string;
  // Intent Agent now emits the structured, weighted Constraint[] form
  // (mandatory/optional + priority) rather than the flat IntentConstraints
  // shape -- IntentConstraints itself is retained above for any external
  // consumer still on the old shape, but no agent constructs it anymore.
  constraints: Constraint[];
  // Soft wishes ("fast", "cheapest", "X is not a concern") as scoring weights.
  preferences?: Preferences;
  // T4.1a: the monthly volume for a single-capability request (L3).
  volume?: UsageVolume;
  // T4.1a: present only for a chain of two to four capabilities. capability/category then
  // describe the first step, and constraints are limits on the whole chain.
  steps?: IntentStep[];
  // L35: a one-line question for the client when the request is too vague to choose a kind
  // of service ("I need storage"). The request is paused with it instead of being guessed.
  clarify?: string;
  rawInput: string;
}

// Scoring weight per dimension taken from soft words in the request (default weight is 1).
export interface Preferences {
  price?: number;
  uptime?: number;
  latencyMs?: number;
}

// ── Marketplace Data Types ─────────────────────────────────

export interface ServiceCandidate {
  serviceId: string;
  name: string;
  description: string;
  price: number;
  uptime: number;
  endpoint: string;
  similarityScore?: number;
  // surfaced from the dataset's latencyMs field (v1.1.0) so Negotiator's
  // scoring algorithm has a real latency dimension to normalize and weight,
  // not just price/uptime. Optional since older dataset records predate it.
  latencyMs?: number;
  // Catalog category (one of SERVICE_CATEGORIES), checked against Intent.category.
  capability?: string;
  // How `price` was derived (T3.4), e.g. "estimated USD/month at 100,000 emails/month"; absent
  // for the original synthetic catalogue, whose price is a per-request figure.
  priceBasis?: string;
  // T4.1 (L1): what a flat monthly plan covers. quota: `includedUnits` per month;
  // unmetered: volume does not change the price; unknown: not confirmed.
  volumeBasis?: "quota" | "unmetered" | "unknown";
  includedUnits?: UsageVolume;
  // The catalogue holds the provider's cheaper plan; other plans exist for other usage.
  otherPlans?: boolean;
  // T4.1b (L2/L3): the provider's own price, so the Negotiator can re-price at the stated volume.
  listPrice?: number;
  priceUnit?: string;
  currency?: string;
  // Set by the Negotiator when the stated volume was used or could not be checked.
  volumeNote?: string;
}

// ── Negotiator/Optimizer Output ────────────────────────────

export interface CompositionChoice {
  // carries the retrieval Evidence through to the final composition and
  // explanation, not just the raw candidate fields.
  service: ServiceCandidateWithEvidence;
  score: number;
  reason: string;
}

export interface CompositionBlueprint {
  requestId: string;
  chosen: CompositionChoice;
  alternatives: CompositionChoice[];
}

// ── Explainer Output ────────────────────────────────────────
// extends Composition (not the older CompositionBlueprint) so the final
// explained result still carries its iteration number and full ScoreBreakdown.

export interface ExplainedBlueprint extends Composition {
  explanation: string;
  // "model" when the language model's wording passed the claim check, "facts" when the
  // deterministic fact sheet was used instead.
  explanationSource?: "model" | "facts";
}

// ── Scoped Payloads (inter-agent communication) ─────────────

// every agent input optionally carries the decisionId Conductor assigned
// to *this* invocation and the parentDecisionId of whichever prior decision fed
// into it -- letting each agent's own DecisionProvenance record link back into
// a reconstructable per-request causal chain, without changing any agent's
// actual output contract.
export interface InputGuardAgentInput {
  requestId: string;
  rawInput: string;
  decisionId?: string;
  parentDecisionId?: string;
}

export interface InputGuardAgentOutput {
  requestId: string;
  rawInput: string;
  sanitizedInput: string;
  flagged: boolean;
  detectedPatterns: string[];
  // L29: set when the request asks for misuse (spam, phishing, covert tracking and similar);
  // the pipeline then refuses it instead of finding a service.
  refused?: { category: string; reason: string };
}

export interface IntentAgentInput {
  requestId: string;
  rawInput: string;
  decisionId?: string;
  parentDecisionId?: string;
}

export interface BrokerAgentInput {
  requestId: string;
  capability: string;
  // Retained on the input for symmetry with the other agents and possible
  // future use, but Broker performs retrieval only -- per the architecture
  // spec (S5.3) it must never filter or rank by constraints. Enforcement is
  // exclusively Negotiator's (S5.4) and Reviewer's (S5.5) responsibility.
  constraints: Constraint[];
  // Intent's catalogue category. When set, the vector search only returns services in
  // that category (a Qdrant payload filter), so near neighbours from other categories
  // never crowd out the right ones.
  category?: string;
  decisionId?: string;
  parentDecisionId?: string;
}

export interface NegotiatorAgentInput {
  requestId: string;
  candidates: ServiceCandidateWithEvidence[];
  constraints: Constraint[];
  iteration: number;
  // on a refinement iteration following a verification failure, the
  // prior iteration's violations are fed back in so re-negotiation is
  // informed rather than blind.
  priorViolations?: Violation[];
  // When set, candidates outside this category are excluded like a failed
  // mandatory constraint.
  requiredCategory?: string;
  // Soft preference weights from Intent; an optional constraint's priority overrides them.
  preferences?: Preferences;
  // T4.1b: the monthly volume to price at and check plan quotas against.
  volume?: UsageVolume;
  // T4.1b: chain mode. Each step is scored on its own; `constraints` then limit the whole
  // chain (total price, combined uptime, total latency).
  steps?: NegotiatorStep[];
  decisionId?: string;
  parentDecisionId?: string;
  // L14: other decisions this one also used (a chain's other Broker step searches).
  relatedDecisionIds?: string[];
}

export interface ReviewerAgentInput {
  requestId: string;
  composition: Composition;
  constraints: Constraint[];
  // Re-verified independently of Negotiator's own category filter.
  requiredCategory?: string;
  // Signed link to the human review page; included in the escalation email (T2.3).
  reviewUrl?: string;
  // T4.1c: the stated monthly volume, so the price and plan quota are re-checked independently.
  volume?: UsageVolume;
  // T4.1c: chain requests. Each step's own limits; `constraints` then limit the whole chain.
  steps?: { capability: string; constraints: Constraint[]; requiredCategory?: string; volume?: UsageVolume; dependsOn: number[] }[];
  decisionId?: string;
  parentDecisionId?: string;
}

export interface ExplainerAgentInput {
  requestId: string;
  composition: Composition;
  // when the approved composition was reached after one or more failed
  // iterations, the full refinement history is passed through so the
  // rationale can reference what was tried and rejected, not just the
  // final choice.
  negotiationHistory?: NegotiationAttempt[];
  decisionId?: string;
  parentDecisionId?: string;
}

// ── Escalation Explanation (Human-in-the-Loop context) ─────

export interface EscalationExplainerInput {
  requestId: string;
  constraints: Constraint[];
  attempts: NegotiationAttempt[];
  decisionId?: string;
  parentDecisionId?: string;
}

// Live testing surfaced a real gap after the bounded refinement loop was added: when Negotiator finds zero candidates
// satisfying the mandatory constraints (a "no valid solution" case, e.g. a constraint
// conflict), it never reaches Reviewer/the normal retry loop at all, so the normal
// escalation path was unreachable for that failure mode -- it just failed silently
// with no SNS notification. This input lets Conductor route that specific failure
// through the same Human-in-the-Loop escalation Reviewer already performs.
// Why a request is escalated without a Negotiator/Reviewer cycle. Optional so that an
// older caller (or an older deployed Lambda) that omits it keeps the original behaviour.
//  - no_valid_candidate: retrieval or the mandatory constraints left nothing to choose.
//  - capability_not_in_catalogue: the request fits no catalogue category at all, so the
//    marketplace does not offer this kind of service.
//  - contradictory_request (L30): the request asks for opposite things at once.
//  - needs_clarification (L35): the request is too vague to pick a kind of service.
export type UnsatisfiableEscalationKind = "no_valid_candidate" | "capability_not_in_catalogue" | "contradictory_request" | "needs_clarification";

export interface UnsatisfiableEscalationInput {
  requestId: string;
  constraints: Constraint[];
  reason: string;
  kind?: UnsatisfiableEscalationKind;
  // L35: the clarifying question shown to the client (needs_clarification only).
  question?: string;
  // Signed link to the human review page; included in the escalation email (T2.3).
  reviewUrl?: string;
  decisionId?: string;
  parentDecisionId?: string;
}

export interface EscalationExplanation {
  requestId: string;
  explanation: string;
  attemptedOptions: ServiceCandidateWithEvidence[];
  // L25: "model" when the model's wording passed the claim check, "facts" for the plain fact text.
  explanationSource?: "model" | "facts";
}

// ── Audit Trail ──────────────────────────────────────────────

export type AgentName =
  | "InputGuardAgent"
  | "IntentAgent"
  | "BrokerAgent"
  | "NegotiatorAgent"
  | "ReviewerAgent"
  | "ExplainerAgent"
  | "HumanInTheLoop"
  // RT1: a pilot participant's judgement of an answer.
  | "PilotParticipant";

export interface AuditRecord {
  requestId: string;
  agent: AgentName;
  timestamp: string;
  input: unknown;
  output: unknown;
  reasoning?: string;
}

// ── Graph Orchestration ──────────────────────────────────────

export interface GraphEdge {
  from: AgentName;
  to: AgentName;
  maxRetries: number;
}

export type PipelineStatus =
  | "in_progress"
  | "completed"
  | "paused_for_review"
  | "failed";

export interface PipelineState {
  requestId: string;
  status: PipelineStatus;
  currentAgent: AgentName;
  retryCount: number;
}

// ── Generalized Constraints  ──────────────
// Extends IntentConstraints (retained, unchanged, still used by every agent
// today) with a structured, weighted representation: a list of individual
// Constraint entries distinguishing a mandatory hard filter from an optional,
// weighted preference. Agents adopt Constraint[] in a later phase; this phase
// only introduces the type.

export type ConstraintOperator = "lt" | "lte" | "gt" | "gte" | "eq";

export interface Constraint {
  field: "price" | "uptime" | "latencyMs" | string;
  operator: ConstraintOperator;
  value: number;
  mandatory: boolean; // true = hard filter, false = weighted preference
  priority?: number; // relative weight, used when mandatory = false
  // T4.1a (L2): a price limit stated per unit ("under $0.05 per image"). Intent converts it
  // to a monthly limit when the request states a volume; otherwise it stays per unit.
  per?: "unit";
}

// ── Multi-service composition (T4.1) ──────────────────────────────────────

// The usage kinds the catalogue's monthly price estimate understands
// (packages/catalogue/src/normalise.ts USAGE).
export const USAGE_UNITS = [
  "requests", "emails", "sms", "characters", "tokens", "pages", "images",
  "users", "events", "minutes", "gb", "payments",
] as const;
export type UsageUnit = (typeof USAGE_UNITS)[number];

// How much of a capability the user says they need each month ("about 100k emails").
export interface UsageVolume {
  amount: number;
  unit: UsageUnit;
}

// One capability in a multi-service request. Its constraints apply to that step alone;
// the Intent's top-level constraints apply to the whole chain.
export interface IntentStep {
  capability: string;
  category?: string;
  constraints: Constraint[];
  volume?: UsageVolume;
  // Indexes of earlier steps this one consumes the output of.
  dependsOn: number[];
}

// ── Evidence (S6.2) ───────────────────────────────────────────────────────
// Attached to a ServiceCandidate to record why it was retrieved, not just
// that it was -- the retrieval source, similarity score, and timestamp.

export type EvidenceSource = "semantic-search" | "structured-metadata-store";

export interface Evidence {
  source: EvidenceSource;
  similarityScore?: number;
  matchedFields?: string[];
  retrievedAt: string; // ISO timestamp
}

export interface ServiceCandidateWithEvidence extends ServiceCandidate {
  evidence: Evidence[];
}

// ── Score Breakdown (S6.3) ────────────────────────────────────────────────
// The full per-dimension output of the deterministic scoring algorithm,
// replacing a single opaque score with a recoverable breakdown.

export interface ScoreDimensions {
  price: number;
  uptime: number;
  latency?: number;
  capability?: number;
}

export interface ScoreBreakdown {
  requestId: string;
  candidateId: string;
  dimensions: ScoreDimensions; // each normalized to [0, 1]
  weights: ScoreDimensions;
  totalScore: number;
  constraintStatus: "pass" | "fail"; // self-reported by the negotiation agent
  violatedConstraints: string[];
  // True when only one candidate survived the hard filters, so there was no real choice.
  soleSurvivor?: boolean;
  // How the dimensions were scored: against fixed catalogue references for the category
  // (comparable across requests), or relative to the other candidates (fallback only).
  basis?: "catalogue-references" | "relative-to-candidates";
}

// ── Composition (S6.4) ────────────────────────────────────────────────────
// Extends CompositionBlueprint (retained, unchanged) with the iteration
// number and full score breakdown needed for the bounded refinement loop
// and the decision-provenance chain.

// A candidate the Negotiator excluded before scoring, with the plain-language rule it failed.
export interface RejectedCandidate {
  serviceId: string;
  name: string;
  reason: string;
}

export interface NegotiatorStep {
  capability: string;
  candidates: ServiceCandidateWithEvidence[];
  constraints: Constraint[];
  requiredCategory?: string;
  volume?: UsageVolume;
  dependsOn: number[];
}

// T4.1b: the chosen combination for a chain request.
export interface ChainComposition {
  steps: { capability: string; chosen: CompositionChoice; dependsOn: number[] }[];
  // Sum of step prices, product of step uptimes (as a percentage), sum of step latencies.
  totals: { price: number; uptime: number; latencyMs?: number };
  // Mean of the step scores.
  score: number;
  // How many combinations were compared, and how many met the chain-wide limits.
  combinationsCompared: number;
  combinationsValid: number;
  // T4.1d: the composition graph, one edge per dependency (output of `from` feeds `to`).
  edges?: { from: string; to: string }[];
}

export interface Composition extends CompositionBlueprint {
  iteration: number;
  scoreBreakdown: ScoreBreakdown;
  // Every candidate excluded by a hard filter (wrong category, a failed mandatory
  // constraint, or rejected on an earlier attempt), so explanations can name them.
  rejected?: RejectedCandidate[];
  chain?: ChainComposition;
}

// ── Violation (S6.5) ──────────────────────────────────────────────────────
// The verification agent's structured failure output, fed back into the
// negotiation agent on the next refinement iteration.

export interface Violation {
  constraint: string;
  actualValue: number | string;
  requiredValue: number | string;
  severity: "hard" | "soft";
  affectedCandidate: string;
  correctiveAction: string;
}

// ── ReviewerResult (S6.6) ─────────────────────────────────────────────────
// Replaces the boolean-only ReviewerAgentOutput.approved with a structured
// result carrying every violation found.

export interface ReviewerResult {
  requestId: string;
  decisionId: string;
  approved: boolean;
  violations: Violation[];
  iteration: number;
  // Practical additions beyond the architecture spec's minimal definition:
  // Conductor needs the reviewed composition back (to hand to Explainer or
  // to promote on the next iteration) and an explicit escalation flag
  // (iteration reached the configured maximum without a passing result).
  composition: Composition;
  escalated: boolean;
}

// ── NegotiationAttempt (S6.6 in the architecture spec) ───────────────────
// One complete negotiation/verification round within the bounded refinement
// loop; the ordered sequence of these forms the refinement history the
// Explainer consumes on escalation.

export interface NegotiationAttempt {
  iteration: number;
  composition: Composition;
  reviewerResult: ReviewerResult;
  timestamp: string;
}

// ── DecisionProvenance (S6.7) ─────────────────────────────────────────────
// Extends AuditRecord (retained, unchanged, still what @sage/audit writes
// today) with the causal-chain fields: a stable decisionId, an optional
// parentDecisionId linking to the preceding decision, the iteration number,
// and the score/constraint/evidence context behind that specific decision.

// Token usage reported by the language-model API for one call.
export interface LlmUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

// Converts an OpenAI-compatible "usage" object (as Groq returns it) into LlmUsage, or
// undefined when the response did not include usable counts.
export function toLlmUsage(raw: unknown): LlmUsage | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const u = raw as Record<string, unknown>;
  const prompt = u.prompt_tokens, completion = u.completion_tokens, total = u.total_tokens;
  if (typeof prompt !== "number" || typeof completion !== "number" || typeof total !== "number") return undefined;
  return { promptTokens: prompt, completionTokens: completion, totalTokens: total };
}

// One pipeline stage's wall-clock time, measured by the Conductor around each call.
export interface StageTiming {
  stage: string;
  durationMs: number;
}

export interface DecisionProvenance extends AuditRecord {
  decisionId: string;
  parentDecisionId?: string;
  // L14: further inputs besides the parent (a chain's other Broker decisions).
  relatedDecisionIds?: string[];
  iteration: number;
  // Latency and cost evidence: how long the agent's own work took, the language-model
  // tokens it used (LLM agents only), and whether this was the first record written by
  // its process (a cold start, for a Lambda container).
  durationMs?: number;
  usage?: LlmUsage;
  coldStart?: boolean;
  score?: ScoreBreakdown;
  constraintStatus?: "pass" | "fail" | "n/a";
  evidence?: Evidence[];
  status: "success" | "failure" | "escalated";
}

// Keep-warm ping (T2.6): a scheduled rule invokes every agent with { warmup: true }; each
// answers { warmed: true } after opening its connections, and does no real work.
export interface WarmupEvent {
  warmup: true;
}
export const WARMED = { warmed: true } as const;
export function isWarmup(event: unknown): event is WarmupEvent {
  return typeof event === "object" && event !== null && (event as { warmup?: unknown }).warmup === true;
}
