import { describe, it, expect, beforeAll, afterAll } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as cdk from "aws-cdk-lib";
import { Template, Match } from "aws-cdk-lib/assertions";
import { SageStagingStack } from "../lib/staging-stack";

// L31: a load-test copy of the agents. Placeholder bundles as in sage-stack.test.ts.
const AGENT_NAMES = ["input-guard", "intent", "broker", "negotiator", "reviewer", "explainer"];
const createdPlaceholders: string[] = [];
const synthRoot = fs.mkdtempSync(path.join(os.tmpdir(), "sage-staging-test-"));

for (const name of AGENT_NAMES) {
  const distDir = path.join(__dirname, "..", "..", "..", "agents", name, "dist");
  if (!fs.existsSync(distDir)) {
    fs.mkdirSync(distDir, { recursive: true });
    fs.writeFileSync(path.join(distDir, "index.js"), "exports.handler = async () => ({});\n");
    createdPlaceholders.push(distDir);
  }
}
beforeAll(() => {});
afterAll(() => {
  for (const dir of createdPlaceholders) fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(synthRoot, { recursive: true, force: true });
});

function synth(): Template {
  const app = new cdk.App({ outdir: synthRoot });
  const stack = new SageStagingStack(app, "TestStaging", { env: { region: "ap-south-1", account: "123456789012" } });
  return Template.fromStack(stack);
}

describe("SageStagingStack (L31 load test)", () => {
  const template = synth();
  const fns = template.findResources("AWS::Lambda::Function", { Properties: { FunctionName: Match.stringLikeRegexp("^sage-") } });

  it("has the 8 agent functions, all named sage-staging-* so production is never touched", () => {
    const names = Object.values(fns).map((f: any) => f.Properties.FunctionName);
    expect(names).toHaveLength(8);
    expect(names.every((n: string) => n.startsWith("sage-staging-"))).toBe(true);
  });

  it("runs every agent with stub models, so a load test uses no language-model quota", () => {
    for (const f of Object.values(fns) as any[]) expect(f.Properties.Environment.Variables.LLM_MODE).toBe("stub");
  });

  it("has its own tables and topic, and no Conductor instance or API", () => {
    const tables = Object.values(template.findResources("AWS::DynamoDB::Table")).map((t: any) => t.Properties.TableName);
    expect(tables.length).toBeGreaterThan(0);
    expect(tables.every((n: string) => n.startsWith("staging_"))).toBe(true);
    template.hasResourceProperties("AWS::SNS::Topic", { TopicName: "sage-staging-hitl-escalation" });
    template.resourceCountIs("AWS::EC2::Instance", 0);
    template.resourceCountIs("AWS::ApiGateway::RestApi", 0);
  });
});
