// T4.3: 95% intervals and paired McNemar tests on the existing single runs (no model calls).
//   npx tsx evaluation/src/stats-report.ts   ->  evaluation/results/t43-stats.json
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { wilson, mcnemarExact } from "./stats";
import { TEST_CASES } from "./test-cases";

const dir = join(__dirname, "..", "results");
const load = (f: string) => JSON.parse(readFileSync(join(dir, f), "utf8"));
const pct = (x: number) => `${(100 * x).toFixed(1)}%`;
const ci = (k: number, n: number) => { const [a, b] = wilson(k, n); return `${pct(a)} to ${pct(b)}`; };
const fmtP = (p: number) => (p < 0.001 ? "<0.001" : p.toFixed(3));

// 1. The 27-case conditions: selection accuracy, Full SAGE paired against each other condition.
const raw = load("raw-results.json").conditions as Record<string, any[]>;
const index = new Map(TEST_CASES.map((t) => [t.id, t]));
const correct = (r: any) => {
  const tc: any = index.get(r.testCaseId) ?? {};
  const eo = tc.expectedOutcome ?? r.expectedOutcome, es = tc.expectedServiceId ?? r.expectedServiceId;
  return r.actualOutcome === eo && (!es || r.actualServiceId === es);
};
const byId = (rs: any[]) => new Map(rs.map((r) => [r.testCaseId, correct(r)]));
const full = byId(raw.FullSAGE);
const conditions = Object.entries(raw).map(([name, rs]) => {
  const k = rs.filter(correct).length, n = rs.length;
  const other = byId(rs);
  let b = 0, c = 0;
  for (const [id, f] of full) { const o = other.get(id); if (o === undefined) continue; if (f && !o) b++; if (!f && o) c++; }
  return { name, correct: k, n, ci: wilson(k, n), vsFullSage: name === "FullSAGE" ? null : { onlyFull: b, onlyThis: c, p: mcnemarExact(b, c) } };
});

// 2. The 160-case runs, paired by case id.
const runs = [["before L35/L36", "t42-scored-before-l35.json"], ["after L35/L36", "t42-scored-before-l37.json"], ["after L37/L38", "t42-scored.json"]] as const;
const rows = (f: string) => (Object.values(load(f)).find(Array.isArray) as any[]);
const t42 = runs.map(([label, f]) => {
  const rs = rows(f);
  const types: Record<string, { k: number; n: number; ci: [number, number] }> = {};
  for (const r of rs) { const t = (types[r.type] ??= { k: 0, n: 0, ci: [0, 0] }); t.n++; if (r.pass) t.k++; }
  for (const t of Object.values(types)) t.ci = wilson(t.k, t.n);
  const k = rs.filter((r) => r.pass).length;
  return { label, file: f, passed: k, n: rs.length, ci: wilson(k, rs.length), types, pass: new Map(rs.map((r) => [r.id, !!r.pass])) };
});
const pair = (a: typeof t42[0], b: typeof t42[0]) => {
  let x = 0, y = 0;
  for (const [id, p] of a.pass) { const q = b.pass.get(id); if (q === undefined) continue; if (p && !q) x++; if (!p && q) y++; }
  return { from: a.label, to: b.label, lost: x, gained: y, p: mcnemarExact(x, y) };
};
const comparisons = [pair(t42[0], t42[1]), pair(t42[1], t42[2]), pair(t42[0], t42[2])];

writeFileSync(join(dir, "t43-stats.json"), JSON.stringify({
  generatedAt: new Date().toISOString(),
  method: "Wilson 95% intervals; exact two-sided McNemar on paired per-case correctness. Single runs: intervals cover case sampling, not run-to-run model variation.",
  conditions, t42: t42.map(({ pass, ...r }) => r), comparisons,
}, null, 2));

console.log("| Condition | Selection accuracy | 95% interval | vs Full SAGE (only Full / only this) | p |\n|---|---|---|---|---|");
for (const c of conditions) console.log(`| ${c.name} | ${c.correct}/${c.n} | ${ci(c.correct, c.n)} | ${c.vsFullSage ? `${c.vsFullSage.onlyFull} / ${c.vsFullSage.onlyThis}` : "-"} | ${c.vsFullSage ? fmtP(c.vsFullSage.p) : "-"} |`);
console.log("\n| 160-case run | Passed | 95% interval |\n|---|---|---|");
for (const r of t42) console.log(`| ${r.label} | ${r.passed}/${r.n} | ${ci(r.passed, r.n)} |`);
console.log("\n| Type (latest run) | Passed | 95% interval |\n|---|---|---|");
for (const [t, v] of Object.entries(t42[2].types)) console.log(`| ${t} | ${v.k}/${v.n} | ${ci(v.k, v.n)} |`);
console.log("\n| Comparison | Lost | Gained | McNemar p |\n|---|---|---|---|");
for (const c of comparisons) console.log(`| ${c.from} -> ${c.to} | ${c.lost} | ${c.gained} | ${fmtP(c.p)} |`);
