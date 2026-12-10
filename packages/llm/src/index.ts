// Language-model calls for SAGE agents (T2.7).
//
// One chat() for every agent that needs a model. Providers are tried in order
// (LLM_PROVIDERS, default "groq,openrouter"); each call has a timeout, and a provider that
// fails 3 times in a row is skipped for 60 s (circuit breaker), so a Groq outage or a used-up
// free quota falls back to the next provider instead of failing the request. Bedrock is
// implemented but off by default: this AWS account cannot call Bedrock models yet
// ("Operation not allowed"); once AWS unblocks it, set LLM_PROVIDERS=bedrock,groq,cerebras.
//
// Every provider failure is logged with console.warn. Groq's keep the wording
// "Groq API error (<status>)", which the CloudWatch quota alarm (T2.5) searches for.
import { resolveSecret } from "@sage/secrets";
import { toLlmUsage, SERVICE_CATEGORIES, type LlmUsage } from "@sage/shared-types";

export interface ChatRequest {
  system: string;
  user: string;
  maxTokens: number;
  temperature?: number;
  seed?: number;
  // Asks for JSON matching this schema (strictly where the provider supports it).
  jsonSchema?: { name: string; schema: object };
  // Time limit for the first provider tried; default 8 s.
  timeoutMs?: number;
  // Time limit for any later (fallback) provider; defaults to timeoutMs. Free fallback
  // models answer more slowly (measured live 2026-11-08: often over 6 s), so callers give
  // them longer while a broken primary still fails fast.
  fallbackTimeoutMs?: number;
}

export interface ChatResult {
  text: string;
  usage?: LlmUsage;
  provider: string;
  model: string;
  // Providers that were tried first and failed.
  fallbackFrom?: string[];
}

interface OpenAiStyleProvider {
  kind: "openai";
  name: string;
  label: string;
  url: string;
  model: string;
  keyEnv: string;
  keyParam: string;
  // "schema": strict json_schema; "object": json_object (the prompt describes the shape).
  jsonMode: "schema" | "object";
  extra?: Record<string, unknown>;
  headers?: Record<string, string>;
}
interface BedrockProvider {
  kind: "bedrock";
  name: "bedrock";
  label: string;
  model: string;
}
type Provider = OpenAiStyleProvider | BedrockProvider;

const PROVIDERS: Record<string, Provider> = {
  groq: {
    kind: "openai",
    name: "groq",
    label: "Groq",
    url: "https://api.groq.com/openai/v1/chat/completions",
    model: process.env.GROQ_MODEL || "openai/gpt-oss-20b",
    keyEnv: "GROQ_API_KEY",
    keyParam: "/sage/shared/GROQ_API_KEY",
    jsonMode: "schema",
    // gpt-oss is a reasoning model; reasoning tokens count against max_tokens.
    extra: { reasoning_effort: "low" },
  },
  // Free fallback without a payment method (chosen 2026-11-07 after Cerebras asked for a
  // card). Free models are capped at a low daily request count, which suits a backup.
  openrouter: {
    kind: "openai",
    name: "openrouter",
    label: "OpenRouter",
    url: "https://openrouter.ai/api/v1/chat/completions",
    // openrouter/free routes to whichever free model is available: in the live test a
    // single free model (gemma-4-31b) was rate-limited upstream (429) while the router answered.
    model: process.env.OPENROUTER_MODEL || "openrouter/free",
    keyEnv: "OPENROUTER_API_KEY",
    keyParam: "/sage/shared/OPENROUTER_API_KEY",
    jsonMode: "object",
    headers: { "X-Title": "SAGE" },
  },
  // Opt-in only (its key now needs a payment method).
  cerebras: {
    kind: "openai",
    name: "cerebras",
    label: "Cerebras",
    url: "https://api.cerebras.ai/v1/chat/completions",
    model: process.env.CEREBRAS_MODEL || "gpt-oss-120b",
    keyEnv: "CEREBRAS_API_KEY",
    keyParam: "/sage/shared/CEREBRAS_API_KEY",
    jsonMode: "object",
  },
  bedrock: {
    kind: "bedrock",
    name: "bedrock",
    label: "Bedrock",
    model: process.env.BEDROCK_MODEL || "apac.amazon.nova-micro-v1:0",
  },
};

function order(): Provider[] {
  return (process.env.LLM_PROVIDERS || "groq,openrouter")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => PROVIDERS[s])
    .map((s) => PROVIDERS[s]);
}

// ---------------------------------------------------------------- circuit breaker
const FAILURE_THRESHOLD = 3;
const COOL_DOWN_MS = 60_000;
let clock: () => number = Date.now;
const breakers = new Map<string, { failures: number; openUntil: number }>();

/** For tests only. */
export function _setClock(fn: () => number): void {
  clock = fn;
}

function isOpen(name: string): boolean {
  const b = breakers.get(name);
  return !!b && b.openUntil > clock();
}
function recordFailure(name: string): void {
  const b = breakers.get(name) ?? { failures: 0, openUntil: 0 };
  b.failures += 1;
  if (b.failures >= FAILURE_THRESHOLD) {
    b.openUntil = clock() + COOL_DOWN_MS;
    b.failures = 0;
  }
  breakers.set(name, b);
}
function recordSuccess(name: string): void {
  breakers.delete(name);
}

// ---------------------------------------------------------------- providers
const keyCache = new Map<string, string>();
async function key(p: OpenAiStyleProvider): Promise<string> {
  const cached = keyCache.get(p.name);
  if (cached) return cached;
  const k = await resolveSecret(p.keyEnv, p.keyParam);
  keyCache.set(p.name, k);
  return k;
}

class MissingKey extends Error {}
const DECLINED = /\b(?:I(?:'|’|\u2019)?m sorry|I am sorry|I can(?:no|'|’|\u2019)t (?:help|assist|comply)|I cannot (?:help|assist|comply)|I won(?:'|’|\u2019)t (?:help|assist))\b/i;

async function callOpenAiStyle(p: OpenAiStyleProvider, req: ChatRequest, signal: AbortSignal) {
  let apiKey: string;
  try {
    apiKey = await key(p);
  } catch (err) {
    throw new MissingKey(err instanceof Error ? err.message : String(err));
  }
  const response_format = req.jsonSchema
    ? p.jsonMode === "schema"
      ? { type: "json_schema", json_schema: req.jsonSchema }
      : { type: "json_object" }
    : undefined;
  const res = await fetch(p.url, {
    method: "POST",
    signal,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}`, ...(p.headers ?? {}) },
    body: JSON.stringify({
      model: p.model,
      max_tokens: req.maxTokens,
      ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
      ...(req.seed !== undefined ? { seed: req.seed } : {}),
      ...(response_format ? { response_format } : {}),
      ...(p.extra ?? {}),
      messages: [
        { role: "system", content: req.system },
        { role: "user", content: req.user },
      ],
    }),
  });
  if (!res.ok) {
    throw new Error(`${p.label} API error (${res.status}): ${(await res.text()).slice(0, 300)}`);
  }
  const body = await res.json();
  const text = body?.choices?.[0]?.message?.content;
  if (typeof text !== "string" || !text.trim()) throw new Error(`${p.label} returned an empty answer`);
  return { text, usage: toLlmUsage(body.usage) };
}

let bedrockClient: any;
async function callBedrock(p: BedrockProvider, req: ChatRequest, signal: AbortSignal) {
  const { BedrockRuntimeClient, ConverseCommand } = await import("@aws-sdk/client-bedrock-runtime");
  bedrockClient ??= new BedrockRuntimeClient({ region: process.env.AWS_REGION || "ap-south-1" });
  const out = await bedrockClient.send(
    new ConverseCommand({
      modelId: p.model,
      system: [{ text: req.system + (req.jsonSchema ? "\nReturn only JSON." : "") }],
      messages: [{ role: "user", content: [{ text: req.user }] }],
      inferenceConfig: { maxTokens: req.maxTokens, ...(req.temperature !== undefined ? { temperature: req.temperature } : {}) },
    }),
    { abortSignal: signal }
  );
  const text = out?.output?.message?.content?.find((c: { text?: string }) => c.text)?.text;
  if (!text) throw new Error("Bedrock returned an empty answer");
  const u = out.usage;
  const usage: LlmUsage | undefined = u
    ? { promptTokens: u.inputTokens ?? 0, completionTokens: u.outputTokens ?? 0, totalTokens: u.totalTokens ?? 0 }
    : undefined;
  return { text, usage };
}

// ---------------------------------------------------------------- stub mode (T2.8)
// LLM_MODE=stub answers instantly without any provider, so load tests never use a free
// quota. JSON requests (Intent) get a schema-shaped answer whose category is guessed from
// keywords; text requests (the Explainer) get the user prompt back, which for the Explainer
// is its fact sheet, so the claim check passes.
export function isStubMode(): boolean {
  return process.env.LLM_MODE === "stub";
}

const STUB_KEYWORDS: [RegExp, string][] = [
  [/\b(image|photo|thumbnail|resiz)/i, "image-resizing"],
  [/\b(video|transcod)/i, "video-transcoding"],
  [/\b(speech|transcri|voice)/i, "speech-transcription"],
  [/\b(storage|store files|bucket|archiv)/i, "object-storage"],
  [/\b(cdn|content delivery|edge)/i, "content-delivery"],
  [/\b(email|e-mail|mail)/i, "email-delivery"],
  [/\b(sms|whatsapp|text message)/i, "messaging"],
  [/\b(auth|login|sign[- ]?in|sso|identity)/i, "authentication"],
  [/\b(payment|card|checkout)/i, "payment-processing"],
  [/\b(inference|model serving|machine learning)/i, "ml-inference"],
  [/\b(embedding)/i, "embedding-generation"],
  [/\b(analytics|events? tracking|dashboard)/i, "product-analytics"],
  [/\b(queue)/i, "message-queue"],
  [/\b(search)/i, "full-text-search"],
  [/\b(pdf|document)/i, "document-generation"],
  [/\b(compute|server|vm|virtual machine|instance)/i, "compute"],
  [/\b(geolocat|geocod|location)/i, "geolocation"],
];

function stubAnswer(req: ChatRequest): ChatResult {
  let text = req.user;
  if (req.jsonSchema) {
    const hit = STUB_KEYWORDS.find(([re, cat]) => re.test(req.user) && (SERVICE_CATEGORIES as readonly string[]).includes(cat));
    text = JSON.stringify({ capability: req.user.slice(0, 200), category: hit ? hit[1] : "unknown", constraints: [] });
  }
  return { text, provider: "stub", model: "stub", usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 } };
}

// ---------------------------------------------------------------- short rate limits (L21)
// Groq's free tier allows 8,000 tokens a minute; a burst gets a 429 that says "Please try
// again in 1.0875s". Waiting that long and asking Groq once more beats falling back to a
// free model that often answers empty. Longer waits (the daily quota) fall back at once.
const MAX_RETRY_WAIT_MS = 3000;
let sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms));

/** For tests only. */
export function _setSleep(fn: (ms: number) => Promise<void>): void {
  sleep = fn;
}

export function retryWaitMs(message: string): number | undefined {
  if (!/\((429)\)/.test(message)) return undefined;
  const m = /try again in (?:(\d+)m)?(\d+(?:\.\d+)?)s/i.exec(message);
  if (!m) return undefined;
  const ms = Math.ceil((Number(m[1] ?? 0) * 60 + Number(m[2])) * 1000) + 100;
  return ms <= MAX_RETRY_WAIT_MS ? ms : undefined;
}

// ---------------------------------------------------------------- chat
export async function chat(req: ChatRequest): Promise<ChatResult> {
  if (isStubMode()) {
    const delay = Number(process.env.LLM_STUB_DELAY_MS) || 0;
    if (delay > 0) await new Promise((r) => setTimeout(r, delay));
    return stubAnswer(req);
  }
  const failed: string[] = [];
  const reasons: string[] = [];
  const providers = order();
  for (const [index, p] of providers.entries()) {
    if (isOpen(p.name)) {
      reasons.push(`${p.name}: skipped, circuit open after repeated failures`);
      continue;
    }
    // By position in the configured order, not by attempt count: when the primary is
    // skipped (circuit open), the fallback still gets its longer limit (found in the drill).
    const limit = index === 0 ? (req.timeoutMs ?? 8000) : (req.fallbackTimeoutMs ?? req.timeoutMs ?? 8000);
    for (let attempt = 1; attempt <= 2; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), limit);
      try {
        const out = p.kind === "openai" ? await callOpenAiStyle(p, req, controller.signal) : await callBedrock(p, req, controller.signal);
        recordSuccess(p.name);
        return { ...out, provider: p.name, model: p.model, ...(failed.length ? { fallbackFrom: failed } : {}) };
      } catch (err) {
        const message = controller.signal.aborted
          ? `${p.label} timed out after ${limit} ms`
          : err instanceof Error
            ? err.message
            : String(err);
        // L21: a short per-minute limit is waited out once, without counting as a failure.
        const wait = attempt === 1 && !controller.signal.aborted ? retryWaitMs(message) : undefined;
        if (wait !== undefined) {
          console.warn(`LLM provider ${p.name} rate limited, retrying in ${wait} ms: ${message}`);
          clearTimeout(timer);
          await sleep(wait);
          continue;
        }
        reasons.push(`${p.name}: ${message}`);
        // A missing key is a configuration gap, not an outage: it never opens the circuit.
        // Nor does a model declining a hostile prompt (L41): the provider is healthy, and a
        // few such prompts must not switch the model off for everyone else.
        if (!(err instanceof MissingKey) && !DECLINED.test(message) && !message.includes("json_validate_failed")) {
          recordFailure(p.name);
          failed.push(p.name);
          console.warn(`LLM provider ${p.name} failed: ${message}`);
        }
        break;
      } finally {
        clearTimeout(timer);
      }
    }
  }
  throw new Error(`No language model answered. ${reasons.join("; ")}`);
}
