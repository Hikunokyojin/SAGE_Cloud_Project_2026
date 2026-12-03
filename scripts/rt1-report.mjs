#!/usr/bin/env node
// RT1 pilot results from the audit trail: participants, judged requests, share judged right.
//
//   node scripts/rt1-report.mjs [--out evaluation/results/rt1-pilot.json]
//
// Reads the PilotParticipant records the Conductor writes (POST /pilot/requests/:id/feedback).
// Participants appear only as hashed ids. If a request was judged twice, the last judgement counts.
// Target (plan RT1): 15+ participants, 300+ requests, at least 90% judged right.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";

const args = Object.fromEntries(process.argv.slice(2).reduce((p, a, i, all) => (a.startsWith("--") ? [...p, [a.slice(2), all[i + 1]]] : p), []));
let items = [];
let start;
do {
  const out = JSON.parse(execFileSync("aws", [
    "dynamodb", "scan", "--region", "ap-south-1", "--table-name", "agent_decisions",
    "--filter-expression", "#ag = :a", "--expression-attribute-names", JSON.stringify({ "#ag": "agent" }), "--expression-attribute-values", JSON.stringify({ ":a": { S: "PilotParticipant" } }),
    "--output", "json", ...(start ? ["--starting-token", start] : []),
  ], { encoding: "utf8", maxBuffer: 1 << 28 }));
  items = items.concat(out.Items ?? []);
  start = out.NextToken;
} while (start);

const latest = new Map();
for (const it of items.sort((a, b) => a.timestamp.S.localeCompare(b.timestamp.S))) {
  latest.set(it.requestId.S, { participant: JSON.parse(it.input.S).participant, ...JSON.parse(it.output.S), at: it.timestamp.S });
}
const rows = [...latest.entries()].map(([requestId, v]) => ({ requestId, ...v }));
const participants = new Map();
for (const r of rows) participants.set(r.participant, (participants.get(r.participant) ?? 0) + 1);
const right = rows.filter((r) => r.correct).length;
const summary = {
  date: new Date().toISOString(),
  participants: participants.size,
  judgedRequests: rows.length,
  judgedRight: right,
  shareRight: rows.length ? +(right / rows.length).toFixed(3) : 0,
  target: { participants: 15, requests: 300, shareRight: 0.9 },
  met: participants.size >= 15 && rows.length >= 300 && right / rows.length >= 0.9,
  requestsPerParticipant: Object.fromEntries(participants),
  notRight: rows.filter((r) => !r.correct).map(({ requestId, comment, at }) => ({ requestId, comment, at })),
};
console.log(`RT1: ${summary.participants} participants, ${summary.judgedRequests} judged requests, ${(100 * summary.shareRight).toFixed(1)}% right. Target met: ${summary.met}`);
if (args.out) writeFileSync(args.out, JSON.stringify(summary, null, 2));
