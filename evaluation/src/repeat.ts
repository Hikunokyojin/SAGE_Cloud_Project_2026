// T4.3: five independent runs of the 160 cases, spread over several days because the
// free model allows about 200,000 tokens a day. Progress is kept in a file, so each day's
// chunk resumes where the last one stopped.
import { wilson } from "./stats";

export interface CaseResult {
  pass: boolean;
  status: string;
  why?: string;
  ms?: number;
}
export interface Progress {
  runs: Record<string, Record<string, CaseResult>>;
}

export function pending(progress: Progress, runs: number, ids: string[]): { run: number; id: string }[] {
  const out: { run: number; id: string }[] = [];
  for (let run = 1; run <= runs; run++) {
    const done = progress.runs[String(run)] ?? {};
    for (const id of ids) if (!done[id]) out.push({ run, id });
  }
  return out;
}

// A per-minute limit (a short Retry-After) is waited out; a long one means the day's quota
// is gone. Neither, nor a failure, is a SAGE decision, so it is never scored.
export function stopReason(http: number, body: { status?: string; retryAfterSec?: number }): string | undefined {
  if (http === 503 && body.status === "busy" && (body.retryAfterSec ?? 0) > 120) return "model quota used up";
  if (http === 0 || (http >= 500 && http !== 503)) return `request failed (${http} ${body.status ?? ""})`.trim();
  return undefined;
}

export function summarise(progress: Progress, runs: number, ids: string[]) {
  const perRun = [];
  for (let run = 1; run <= runs; run++) {
    const done = progress.runs[String(run)] ?? {};
    const cases = ids.filter((id) => done[id]).length;
    const passed = ids.filter((id) => done[id]?.pass).length;
    perRun.push({ run, cases, passed, accuracy: cases ? passed / cases : 0, ci95: cases ? wilson(passed, cases) : [0, 1] });
  }
  const full = perRun.filter((r) => r.cases === ids.length);
  const acc = full.map((r) => r.accuracy);
  const mean = acc.length ? acc.reduce((a, b) => a + b, 0) / acc.length : 0;
  const sd = acc.length > 1 ? Math.sqrt(acc.reduce((a, b) => a + (b - mean) ** 2, 0) / (acc.length - 1)) : 0;
  const fullRuns = full.map((r) => progress.runs[String(r.run)]);
  const alwaysPass = fullRuns.length ? ids.filter((id) => fullRuns.every((r) => r[id].pass)) : [];
  const neverPass = fullRuns.length ? ids.filter((id) => fullRuns.every((r) => !r[id].pass)) : [];
  const unstable = fullRuns.length ? ids.filter((id) => !alwaysPass.includes(id) && !neverPass.includes(id)) : [];
  return {
    complete: full.length === runs,
    fullRuns: full.length,
    perRun,
    mean,
    sd,
    min: acc.length ? Math.min(...acc) : 0,
    max: acc.length ? Math.max(...acc) : 0,
    alwaysPass,
    neverPass,
    unstable,
  };
}

export function chosenCategories(result: unknown): string[] {
  const out: string[] = [];
  const walk = (o: any, key: string) => {
    if (!o || typeof o !== "object" || key === "alternatives" || key === "rejected") return;
    if (o.service?.capability) out.push(o.service.capability);
    for (const [k, v] of Object.entries(o)) if (k !== "service") walk(v, k);
  };
  walk(result, "");
  return [...new Set(out)].sort();
}

// Scoring shared by the repeat runs and the ablations (same as evaluation/cases/score-160.mjs).
export function judge(label: { outcome: string; steps: string[] }, body: any): { pass: boolean; why: string } {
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
