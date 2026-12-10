// T4.3 ablations on the 160 labelled cases, in daily chunks (see ablation.ts for the
// conditions). Run after the five repeat runs, which use the same free model quota:
//
//   npx tsx evaluation/src/ablation-160.ts --max 60
//
// Each case goes through conditions A to D in turn, so it is parsed once. It stops for the
// day when the model quota is used up and resumes from results/t43-ablation-progress.json.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { config as loadDotenv } from "dotenv";
import { judge, stopReason } from "./repeat";
import { wilson } from "./stats";
import { withoutReviewer, withoutRenegotiation, llmNegotiator, memoIntent, factSheetExplainer } from "./ablation";

loadDotenv();
process.env.LLM_PROVIDERS = "groq";
process.env.INTENT_CACHE_TABLE_NAME = "";
process.env.AWS_REGION ||= "ap-south-1";

const args = Object.fromEntries(process.argv.slice(2).reduce<[string, string][]>((p, a, i, all) => (a.startsWith("--") ? [...p, [a.slice(2), all[i + 1]]] : p), []));
const MAX = Number(args.max || 60);
const GAP = Number(args.gap || 4000);
const root = path.resolve(__dirname, "..", "..");
const casesDir = path.join(root, "evaluation", "cases");
const results = path.join(root, "evaluation", "results");
const progressFile = path.join(results, "t43-ablation-progress.json");
const summaryFile = path.join(results, "t43-ablation.json");
const cases: { id: string; text: string; type: string }[] = JSON.parse(readFileSync(path.join(casesDir, "t42-cases.json"), "utf8")).cases;
const labels: Record<string, { outcome: string; steps: string[] }> = JSON.parse(readFileSync(path.join(casesDir, "labels-a.json"), "utf8")).labels;
const CONDITIONS = ["A full", "B no reviewer", "C no renegotiation", "D model negotiator"] as const;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Progress = { intents: Record<string, unknown>; results: Record<string, Record<string, { pass: boolean; status: string; why: string }>> };

function repeatsDone(): boolean {
  const f = path.join(results, "t43-repeat.json");
  return existsSync(f) && JSON.parse(readFileSync(f, "utf8")).complete === true;
}

async function pickWithModel(candidates: any[], constraints: unknown): Promise<string | undefined> {
  const { chat } = require("@sage/llm");
  const out = await chat({
    system: 'You choose one cloud service for a request. Reply with JSON {"serviceId": "<id>"} naming one of the candidates that meets every constraint, preferring the best value.',
    user: `Candidates: ${JSON.stringify(candidates.map((c) => ({ serviceId: c.serviceId, price: c.price, uptime: c.uptime, latencyMs: c.latencyMs })))}\nConstraints: ${JSON.stringify(constraints)}`,
    maxTokens: 200,
    temperature: 0,
    seed: 42,
    timeoutMs: 15000,
    jsonSchema: { name: "pick", schema: { type: "object", properties: { serviceId: { type: "string" } }, required: ["serviceId"] } },
  });
  try {
    return JSON.parse(out.text).serviceId;
  } catch {
    return undefined;
  }
}

function baseInvoker(): any {
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { reviewIndependently } = require("./baselines");
  const { escalateUnsatisfiable } = require("@sage/agent-reviewer");
  return {
    inputGuard: require("@sage/agent-input-guard").handler,
    intent: require("@sage/agent-intent").handler,
    broker: require("../../agents/broker/src/index").handler,
    negotiator: require("@sage/agent-negotiator").handler,
    reviewer: reviewIndependently,
    explainer: async () => ({}),
    explainEscalation: async () => ({}),
    escalateUnsatisfiable: async (input: any) => {
      try {
        return await escalateUnsatisfiable(input);
      } catch (err) {
        if (err instanceof Error && err.message.includes("SNS_TOPIC_ARN")) return { requestId: input.requestId, explanation: "escalated", attemptedOptions: [] };
        throw err;
      }
    },
  };
}

async function send(inv: any, text: string): Promise<{ http: number; body: any }> {
  const { runPipeline } = require("@sage/conductor/src/pipeline");
  const { modelBusy } = require("@sage/conductor/src/modelBusy");
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      const r = await runPipeline(randomUUID(), text, inv);
      return { http: r.status === "completed" ? 200 : r.status === "paused_for_review" ? 202 : 422, body: r };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const busy = modelBusy(err);
      if (!busy && /fetch failed|ECONNRESET|ETIMEDOUT|socket hang up|certificate/i.test(message)) {
        await sleep(30_000);
        continue;
      }
      if (!busy) return { http: 500, body: { status: "failed", error: message } };
      const body = { status: "busy", retryAfterSec: busy.retryAfterSec };
      if (stopReason(503, body)) return { http: 503, body };
      await sleep((busy.retryAfterSec + 1) * 1000);
    }
  }
  return { http: 0, body: { status: "gave_up" } };
}

function save(p: Progress) {
  writeFileSync(progressFile, JSON.stringify(p, null, 2));
  const perCondition = CONDITIONS.map((c) => {
    const rows = cases.filter((x) => p.results[c]?.[x.id]);
    const passed = rows.filter((x) => p.results[c][x.id].pass).length;
    const byType: Record<string, string> = {};
    for (const t of [...new Set(cases.map((x) => x.type))]) {
      const of = rows.filter((x) => x.type === t);
      byType[t] = `${of.filter((x) => p.results[c][x.id].pass).length}/${of.length}`;
    }
    return { condition: c, cases: rows.length, passed, accuracy: rows.length ? passed / rows.length : 0, ci95: rows.length ? wilson(passed, rows.length) : [0, 1], byType };
  });
  const complete = perCondition.every((c) => c.cases === cases.length);
  writeFileSync(summaryFile, JSON.stringify({ updated: new Date().toISOString(), complete, perCondition }, null, 2));
}

async function main() {
  if (!repeatsDone() && !process.argv.includes("--force")) {
    console.log("Ablations wait until the five repeat runs are complete (they share the model quota).");
    return;
  }
  const p: Progress = existsSync(progressFile) ? JSON.parse(readFileSync(progressFile, "utf8")) : { intents: {}, results: {} };
  const shared = factSheetExplainer(memoIntent(baseInvoker(), p.intents as Record<string, unknown>));
  const inv: Record<string, any> = {
    "A full": shared,
    "B no reviewer": withoutReviewer(shared),
    "C no renegotiation": withoutRenegotiation(shared),
    "D model negotiator": llmNegotiator(shared, pickWithModel),
  };
  let done = 0;
  let stopped = "";
  outer: for (const c of cases) {
    for (const cond of CONDITIONS) {
      if (p.results[cond]?.[c.id]) continue;
      if (done >= MAX) break outer;
      const { http, body } = await send(inv[cond], c.text);
      const stop = stopReason(http, body);
      if (stop) {
        stopped = `${stop}: ${String(body.error ?? "").slice(0, 200)}`;
        break outer;
      }
      const v = judge(labels[c.id], body);
      (p.results[cond] ??= {})[c.id] = { pass: v.pass, status: body.status, why: v.why };
      save(p);
      done++;
      console.log(`${cond.padEnd(20)} ${v.pass ? "pass" : "FAIL"} ${c.id} ${body.status}`);
      await sleep(GAP);
    }
  }
  save(p);
  console.log(`Ablations: scored ${done}${stopped ? `; stopped: ${stopped}` : ""}.`);
  process.exit(0);
}

main();
