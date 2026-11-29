#!/usr/bin/env node
import "source-map-support/register";
import * as cdk from "aws-cdk-lib";
import { SageStack } from "../lib/sage-stack";
import { SageStagingStack } from "../lib/staging-stack";

const app = new cdk.App();

new SageStack(app, "SageStack", {
  env: {
    region: process.env.CDK_DEFAULT_REGION || "ap-south-1",
    account: process.env.CDK_DEFAULT_ACCOUNT,
  },
  description: "SAGE (Service-Agent Graph Ecosystem) -- agent Lambdas, Conductor EC2, audit trail, HITL escalation",
});

// L31: the load-test copy is only part of the app with `-c staging=1`, so a plain
// `cdk deploy` still deploys production alone.
if (app.node.tryGetContext("staging") === "1") {
  new SageStagingStack(app, "SageStaging", {
    env: { region: process.env.CDK_DEFAULT_REGION || "ap-south-1", account: process.env.CDK_DEFAULT_ACCOUNT },
    description: "SAGE load-test copy of the agent Lambdas (stub models), L31",
  });
}
