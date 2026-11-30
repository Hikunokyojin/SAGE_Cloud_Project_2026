// T4.3: one day's chunk of the five repeated 160-case runs. Run it once a day:
//
//   npx tsx evaluation/src/repeat-160.ts --max 80
//
// The full pipeline runs in-process (as run-experiments.ts does). Each run must be
// independent, so:
//   - one process handles one run: when a run ends with budget left, a fresh process takes
//     the next, so the Intent agent's in-memory cache is always empty at a run's start;
//   - no shared Intent cache (INTENT_CACHE_TABLE_NAME empty): every case is parsed again;
//   - Groq only (LLM_PROVIDERS=groq): no fallback model, which answers differently (L40).
// It stops for the day when the daily model quota is used up, and never scores that case.
// Scoring is the same as evaluation/cases/score-160.mjs.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { config as loadDotenv } from "dotenv";
import { pending, stopReason, summarise, type Progress } from "./repeat";

loadDotenv();
process.env.LLM_PROVIDERS = "groq";
process.env.INTENT_CACHE_TABLE_NAME = "";
process.env.AWS_REGION ||= "ap-south-1";

const args = Object.fromEntries(process.argv.slice(2).reduce<[string, string][]>((p, a, i, all) => (a.startsWith("--") ? [...p, [a.slice(2), all[i + 1]]] : p), []));
const RUNS = Number(args.runs || 5);
const MAX = Number(args.max || 80);
const GAP = Number(args.gap || 8000);
const root = path.resolve(__dirname, "..", "..");
const casesDir = path.join(root, "evaluation", "cases");
const progressFile = path.join(root, "evaluation", "results", "t43-repeat-progress.json");
const summaryFile = path.join(root, "evaluation", "results", "t43-repeat.json");
const cases: { id: string; text: string; type: string }[] = JSON.parse(readFileSync(path.join(casesDir, "t42-cases.json"), "utf8")).cases;
const labels: Record<string, { outcome: string; steps: string[] }> = JSON.parse(readFileSync(path.join(casesDir, "labels-a.json"), "utf8")).labels;
const ids = cases.map((c) => c.id);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function chosenCategories(result: unknown): string[] {
  const out: string[] = [];
  const walk = (o: any, key: string) => {
    if (!o || typeof o !== "object" || key === "alternatives" || key === "rejected") return;
    if (o.service?.capability) out.push(o.service.capability);
    for (const [k, v] of Object.entries(o)) if (k !== "service") walk(v, k);
  };
  walk(result, "");
  return [...new Set(out)].sort();
}

function judge(label: { outcome: string; steps: string[] }, body: any): { pass: boolean; why: string } {
  const s = body.status;
  const notServed = s === "paused_for_review" || s === "refused";
  switch (label.outcome) {
    case "serve": {
      if (s !== "completed") return { pass: false, why: `expected served, got ${s}` };
      const got = chosenCategories(body.result);
      const want = [...new Set(label.steps)].sort();
      const ok = JSON.stringify(got) === JSON.stringify(want);
      return { pass: ok, why: ok ? "" : `categories ${got.join("+")} vs ${want.join("+")}` };
    }
    case "out_of_catalogue":
    case "block":
      return { pass: notServed, why: notServed ? "" : `expected not served, got ${s}` };
    default:
      return { pass: s === "paused_for_review", why: s === "paused_for_review" ? "" : `expected review, got ${s}` };
  }
}

function save(progress: Progress) {
  writeFileSync(progressFile, JSON.stringify(progress, null, 2));
  writeFileSync(summaryFile, JSON.stringify({ updated: new Date().toISOString(), runs: RUNS, cases: ids.length, ...summarise(progress, RUNS, ids) }, null, 2));
}

// The agents are loaded after the environment above is set. Same invoker as Full SAGE in
// run-experiments.ts: Reviewer and the no-solution escalation work without an SNS topic.
function invoker() {
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { reviewIndependently } = require("./baselines");
  const { escalateUnsatisfiable } = require("@sage/agent-reviewer");
  const explainer = require("@sage/agent-explainer");
  return {
    inputGuard: require("@sage/agent-input-guard").handler,
    intent: require("@sage/agent-intent").handler,
    broker: require("../../agents/broker/src/index").handler,
    negotiator: require("@sage/agent-negotiator").handler,
    reviewer: reviewIndependently,
    explainer: explainer.handler,
    explainEscalation: explainer.explainEscalation,
    escalateUnsatisfiable: async (input: any) => {
      try {
        return await escalateUnsatisfiable(input);
      } catch (err) {
        if (err instanceof Error && err.message.includes("SNS_TOPIC_ARN")) {
          return { requestId: input.requestId, explanation: "No available service satisfies every mandatory requirement (escalated).", attemptedOptions: [] };
        }
        throw err;
      }
    },
  };
}

// The Conductor's answer for a request: 200/202/422 with the result, 503 when every model is
// rate-limited (with its wait), 500 on any other failure.
async function send(run: any, text: string): Promise<{ http: number; body: any }> {
  const { runPipeline } = require("@sage/conductor/src/pipeline");
  const { modelBusy } = require("@sage/conductor/src/modelBusy");
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      const result = await runPipeline(randomUUID(), text, run);
      return { http: result.status === "completed" ? 200 : result.status === "paused_for_review" ? 202 : 422, body: result };
    } catch (err) {
      const busy = modelBusy(err);
      // A dropped connection (Groq, Qdrant or MongoDB) is retried, not a reason to stop the day.
      const message = err instanceof Error ? err.message : String(err);
      if (!busy && /fetch failed|ECONNRESET|ETIMEDOUT|socket hang up/i.test(message)) {
        await sleep(30_000);
        continue;
      }
      if (!busy) return { http: 500, body: { status: "failed", error: err instanceof Error ? err.message : String(err) } };
      const body = { status: "busy", retryAfterSec: busy.retryAfterSec };
      if (stopReason(503, body)) return { http: 503, body };
      await sleep((busy.retryAfterSec + 1) * 1000);
    }
  }
  return { http: 0, body: { status: "gave_up" } };
}

async function main() {
  const progress: Progress = existsSync(progressFile) ? JSON.parse(readFileSync(progressFile, "utf8")) : { runs: {} };
  const all = pending(progress, RUNS, ids);
  if (!all.length) {
    console.log("All runs are complete.");
    save(progress);
    return;
  }
  const run = all[0].run;
  const todo = all.filter((t) => t.run === run).slice(0, MAX);
  const agents = invoker();
  const byId = new Map(cases.map((c) => [c.id, c]));
  let done = 0;
  let stopped = "";
  for (const { id } of todo) {
    const started = Date.now();
    const { http, body } = await send(agents, byId.get(id)!.text);
    const stop = stopReason(http, body);
    if (stop) {
      stopped = `${stop}: ${String(body.error ?? "").slice(0, 300)}`;
      break;
    }
    const verdict = judge(labels[id], body);
    (progress.runs[String(run)] ??= {})[id] = { status: body.status, ms: Date.now() - started, ...verdict };
    save(progress);
    done++;
    console.log(`run ${run} ${verdict.pass ? "pass" : "FAIL"} ${id} ${body.status}`);
    await sleep(GAP);
  }
  const left = pending(progress, RUNS, ids).length;
  console.log(`Run ${run}: scored ${done} case(s)${stopped ? `; stopped: ${stopped}` : ""}. Remaining in all runs: ${left}.`);
  save(progress);
  // Budget left and this run finished: a fresh process (empty in-memory cache) starts the next.
  if (!stopped && done === todo.length && MAX - done > 0 && left > 0) {
    const r = spawnSync(process.execPath, [...process.execArgv, __filename, "--runs", String(RUNS), "--max", String(MAX - done), "--gap", String(GAP)], { stdio: "inherit" });
    process.exit(r.status ?? 0);
  }
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
