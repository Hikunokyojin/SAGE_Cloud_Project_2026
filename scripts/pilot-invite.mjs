#!/usr/bin/env node
// RT1 pilot: create participant accounts and write ready-to-send invitations.
//
//   node scripts/pilot-invite.mjs participants.txt
//
// participants.txt: one email address per line. For each new address it creates a Cognito
// user in the pilot pool (no email sent by AWS), sets a random permanent password, and adds an
// invitation to pilot-invitations.local.txt (git-ignored) for the operator to send personally.
// Existing accounts are skipped. Passwords are never printed to the console.
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { randomInt } from "node:crypto";

const REGION = "ap-south-1";
const PAGE = "https://hikunokyojin.github.io/SAGE_Cloud_Project_2026/pilot.html";
const OUT = "pilot-invitations.local.txt";
const aws = (...args) => execFileSync("aws", [...args, "--region", REGION, "--output", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

const file = process.argv[2];
if (!file) {
  console.error("Usage: node scripts/pilot-invite.mjs participants.txt");
  process.exit(1);
}
const emails = [...new Set(readFileSync(file, "utf8").split(/\r?\n/).map((l) => l.trim().toLowerCase()).filter((l) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(l)))];
const stack = JSON.parse(aws("cloudformation", "describe-stacks", "--stack-name", "SageStack"));
const poolId = stack.Stacks[0].Outputs.find((o) => o.OutputKey === "PilotUserPoolId").OutputValue;

// 16 characters from an unambiguous alphabet, with at least one upper, lower and digit (policy: 12+).
function password() {
  const sets = ["ABCDEFGHJKLMNPQRSTUVWXYZ", "abcdefghijkmnpqrstuvwxyz", "23456789"];
  const all = sets.join("");
  const chars = sets.map((s) => s[randomInt(s.length)]);
  while (chars.length < 16) chars.push(all[randomInt(all.length)]);
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join("");
}

let created = 0;
for (const email of emails) {
  try {
    aws("cognito-idp", "admin-get-user", "--user-pool-id", poolId, "--username", email);
    console.log(`skip   ${email} (already has an account)`);
    continue;
  } catch {}
  const pw = password();
  aws("cognito-idp", "admin-create-user", "--user-pool-id", poolId, "--username", email, "--message-action", "SUPPRESS",
    "--user-attributes", `Name=email,Value=${email}`, "Name=email_verified,Value=true");
  aws("cognito-idp", "admin-set-user-password", "--user-pool-id", poolId, "--username", email, "--password", pw, "--permanent");
  appendFileSync(OUT, [
    `To: ${email}`,
    "Subject: Invitation: help test SAGE (about 30 minutes)",
    "",
    "Hello,",
    "",
    "You are invited to try SAGE, which finds the right online service for a need you describe in plain English, and to tell us whether each answer was right. It takes about 20 requests over a week or two, roughly 30 minutes in all.",
    "",
    `Guide and link: ${PAGE}`,
    `Sign-in email: ${email}`,
    `Password: ${pw}`,
    "",
    "Please read the guide first; it explains what is recorded and that you can stop at any time. Reply to this email with any question, or to have your account deleted.",
    "",
    "Thank you!",
    "",
    "----------------------------------------",
    "",
  ].join("\n"));
  created++;
  console.log(`create ${email}`);
}
console.log(`${created} account(s) created; invitations in ${OUT} (contains passwords: send, then delete the file).`);
