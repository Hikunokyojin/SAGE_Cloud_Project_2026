# Staging load test (L31)

Measures the deployed design (one Lambda per agent) at 10, 25 and 50 requests a second without touching production and without using language-model quota.

## What it is

`SageStaging` (`infra/cdk/lib/staging-stack.ts`) is a copy of the 8 agent Lambdas:

- named `sage-staging-*`, with their own `staging_*` DynamoDB tables and `sage-staging-hitl-escalation` topic;
- every agent runs with `LLM_MODE=stub`: no Groq or OpenRouter calls;
- no Conductor EC2 and no API Gateway: a local Conductor in Lambda mode drives the functions, so the 5 req/s production throttle is not in the path;
- the Broker reads the same Qdrant and MongoDB free clusters as production (reads only).

It is part of the CDK app only with `-c staging=1`. A plain `npx cdk deploy` still deploys production alone.

## Before you start

The account must allow more than 10 concurrent Lambda executions (each request uses about 1.07 s of Lambda time, so 25 to 50 req/s needs about 27 to 54). Check:

```powershell
aws service-quotas get-service-quota --region ap-south-1 --service-code lambda --quota-code L-B99A9384 --query Quota.Value
```

With the limit at 10, the test would only measure that limit and would slow production while it runs.

## Run

From `infra/cdk`, after `npm run build:agents` at the repo root:

```powershell
npx cdk deploy SageStaging -c staging=1 --require-approval never
```

Local Conductor against the staging functions (from `services/conductor`, Git Bash):

```sh
PORT=3004 AWS_REGION=ap-south-1 AGENT_INVOKE_MODE=lambda CLIENT_HOURLY_LIMIT=1000000 DAILY_REQUEST_LIMIT=1000000 \
AUDIT_TABLE_NAME=staging_agent_decisions PAUSED_TABLE_NAME=staging_paused_requests \
INPUT_GUARD_FUNCTION_NAME=sage-staging-input-guard INTENT_FUNCTION_NAME=sage-staging-intent \
BROKER_FUNCTION_NAME=sage-staging-broker NEGOTIATOR_FUNCTION_NAME=sage-staging-negotiator \
REVIEWER_FUNCTION_NAME=sage-staging-reviewer EXPLAINER_FUNCTION_NAME=sage-staging-explainer \
ESCALATION_EXPLAINER_FUNCTION_NAME=sage-staging-escalation-explainer \
UNSATISFIABLE_ESCALATION_FUNCTION_NAME=sage-staging-unsatisfiable-escalation npx tsx src/index.ts
```

Load, one rate at a time (repo root), first a short warm-up so cold starts are not counted:

```sh
npm run load-test -- --url http://localhost:3004 --rps 2 --seconds 5
npm run load-test -- --url http://localhost:3004 --rps 10 --seconds 30
npm run load-test -- --url http://localhost:3004 --rps 25 --seconds 30
npm run load-test -- --url http://localhost:3004 --rps 50 --seconds 30
```

About 2,600 requests and 21,000 Lambda invocations in all, inside the free tier.

## Afterwards

Record throughput, p50/p95 and the outcome mix in `docs/EVALUATION.md`, then remove the stack (its tables use `RemovalPolicy.DESTROY`):

```powershell
npx cdk destroy SageStaging -c staging=1 --force
```

## Limits of the result

Stub models answer in milliseconds, so the figure is the ceiling of the pipeline and AWS, not of the language model. With the real free-tier model, the 8,000 tokens a minute limit caps fresh parses at about 4 a minute. The local Conductor stands in for the EC2 one; it runs the same code.
