import * as path from "path";
import { assertFreshBundles } from "./dist-freshness";
import { Construct } from "constructs";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as iam from "aws-cdk-lib/aws-iam";
import * as sns from "aws-cdk-lib/aws-sns";
import * as dynamodb from "aws-cdk-lib/aws-dynamodb";
import { Duration, Stack } from "aws-cdk-lib";

export interface AgentsConstructProps {
  /** SNS topic Reviewer publishes to when it escalates to Human-in-the-Loop. */
  escalationTopic: sns.ITopic;
  /** agent_decisions audit-trail table -- every agent writes its own AuditRecord here. */
  auditTable: dynamodb.ITable;
  /** Shared Intent parse cache (TTL). */
  intentCacheTable: dynamodb.ITable;
  /** L31: function-name prefix; production keeps "sage", the load-test copy uses "sage-staging". */
  namePrefix?: string;
}

/**
 * The five SAGE agents + Input Guard, each an independently deployable Lambda function
 * with its own execution role (least privilege: only the specific agent that calls
 * Bedrock or SNS gets that permission -- no shared "do everything" role).
 *
 * Deployment artifact: each agent's own `npm run build` (esbuild --bundle) output at
 * agents/<name>/dist/index.js -- this construct does not rebuild agent code, it
 * packages whatever is already built there. Run `npm run build --workspace=agents/<name>`
 * for every agent before `cdk synth`/`cdk deploy`.
 *
 * Explainer's dist bundle exports two functions (handler, explainEscalation), so it
 * backs two separate Lambda functions with different handler entry points rather than
 * one function trying to do both jobs.
 */
export class AgentsConstruct extends Construct {
  public readonly inputGuardFn: lambda.Function;
  public readonly intentFn: lambda.Function;
  public readonly brokerFn: lambda.Function;
  public readonly negotiatorFn: lambda.Function;
  public readonly reviewerFn: lambda.Function;
  public readonly unsatisfiableEscalationFn: lambda.Function;
  public readonly explainerFn: lambda.Function;
  public readonly escalationExplainerFn: lambda.Function;

  constructor(scope: Construct, id: string, props: AgentsConstructProps) {
    super(scope, id);
    const prefix = props.namePrefix ?? "sage";

    const region = Stack.of(this).region;
    const account = Stack.of(this).account;

    // Bedrock is unreachable for this AWS account -- model access is blocked at the
    // account-standing level (confirmed with AWS support: not an IAM or region issue,
    // account too new / insufficient billing history, denied on internal review even
    // after upgrading to a paid plan). Intent/Explainer/EscalationExplainer call Groq's
    // free API instead (see their src/index.ts for the full rationale); Broker embeds
    // text locally instead of calling Titan. No function needs bedrock:InvokeModel.
    //
    // AWS's documented pattern for granting decrypt on the account's AWS-managed
    // alias/aws/ssm key without hardcoding its physical key ID (which is account-
    // specific and not something CDK can resolve without a live lookup): scope by
    // kms:ViaService so this only ever applies to KMS calls made through SSM, not a
    // general kms:Decrypt grant. kms.Alias.fromAliasName(...).grantDecrypt() was tried
    // first but synthesizes no policy statement at all for an unresolved alias target
    // (confirmed by grepping the synthesized template) -- this is the reliable version.
    const ssmKmsDecryptPolicy = new iam.PolicyStatement({
      actions: ["kms:Decrypt"],
      resources: ["*"],
      conditions: { StringEquals: { "kms:ViaService": `ssm.${region}.amazonaws.com` } },
    });

    const groqSsmPolicy = new iam.PolicyStatement({
      actions: ["ssm:GetParameter"],
      // T2.7: the fallback provider's key sits next to Groq's.
      resources: [
        `arn:aws:ssm:${region}:${account}:parameter/sage/shared/GROQ_API_KEY`,
        `arn:aws:ssm:${region}:${account}:parameter/sage/shared/OPENROUTER_API_KEY`,
        `arn:aws:ssm:${region}:${account}:parameter/sage/shared/CEREBRAS_API_KEY`,
      ],
    });

    // Audit writers (T2.4): append-only. PutItem to add a record, Query to read the request's
    // latest hash for the chain, and an explicit Deny on changing or removing records, so
    // no later grant can quietly allow it.
    const grantAuditWrite = (fn: lambda.Function) => {
      props.auditTable.grant(fn, "dynamodb:PutItem", "dynamodb:Query");
      fn.addToRolePolicy(
        new iam.PolicyStatement({
          effect: iam.Effect.DENY,
          actions: ["dynamodb:UpdateItem", "dynamodb:DeleteItem", "dynamodb:BatchWriteItem"],
          resources: [props.auditTable.tableArn],
        })
      );
    };

    const agentDir = (name: string) => path.join(__dirname, "..", "..", "..", "agents", name, "dist");
    // Refuse to synthesise from stale bundles (WP3.5 L7).
    assertFreshBundles(path.join(__dirname, "..", "..", ".."), ["input-guard", "intent", "broker", "negotiator", "reviewer", "explainer"]);

    this.inputGuardFn = new lambda.Function(this, "InputGuardFunction", {
      functionName: `${prefix}-input-guard`,
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: "index.handler",
      code: lambda.Code.fromAsset(agentDir("input-guard")),
      timeout: Duration.seconds(10),
      memorySize: 512,
      // Rule-based, no external calls -- the only extra permission needed beyond the
      // default CloudWatch Logs grant is dynamodb:PutItem for its own audit record.
      environment: {
        AUDIT_TABLE_NAME: props.auditTable.tableName,
      },
    });
    grantAuditWrite(this.inputGuardFn);

    this.intentFn = new lambda.Function(this, "IntentFunction", {
      functionName: `${prefix}-intent`,
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: "index.handler",
      code: lambda.Code.fromAsset(agentDir("intent")),
      timeout: Duration.seconds(25),
      memorySize: 512,
      // AWS_REGION is injected automatically by the Lambda runtime -- setting it here
      // is rejected by CDK ("reserved environment variable"). GROQ_API_KEY is fetched
      // at runtime from SSM by the agent's own code (see src/index.ts).
      environment: {
        AUDIT_TABLE_NAME: props.auditTable.tableName,
        INTENT_CACHE_TABLE_NAME: props.intentCacheTable.tableName,
      },
    });
    this.intentFn.addToRolePolicy(groqSsmPolicy);
    props.intentCacheTable.grant(this.intentFn, "dynamodb:GetItem", "dynamodb:PutItem");
    this.intentFn.addToRolePolicy(ssmKmsDecryptPolicy);
    grantAuditWrite(this.intentFn);

    this.brokerFn = new lambda.Function(this, "BrokerFunction", {
      functionName: `${prefix}-broker`,
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: "index.handler",
      code: lambda.Code.fromAsset(agentDir("broker")),
      timeout: Duration.seconds(30),
      // The local embedding model (onnxruntime-node running all-MiniLM-L6-v2) needs real
      // memory and CPU headroom to load and run -- 256MB (enough for a thin API-calling
      // function) is not enough for in-process ML inference.
      memorySize: 1769,
      // MONGO_URI / QDRANT_URL / QDRANT_API_KEY are SSM SecureString parameters, fetched
      // at runtime by the agent's own code (see agents/broker/src/index.ts) --
      // Lambda's Environment.Variables cannot hold an ssm-secure dynamic reference
      // directly (confirmed by cdk synth's own template validation), so this grants
      // read+decrypt on just these three parameter ARNs instead of baking values in.
      environment: {
        TRANSFORMERS_OFFLINE: "1",
        AUDIT_TABLE_NAME: props.auditTable.tableName,
      },
    });
    this.brokerFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["ssm:GetParameter"],
        resources: [
          `arn:aws:ssm:${region}:${account}:parameter/sage/broker/MONGO_URI`,
          `arn:aws:ssm:${region}:${account}:parameter/sage/broker/QDRANT_URL`,
          `arn:aws:ssm:${region}:${account}:parameter/sage/broker/QDRANT_API_KEY`,
        ],
      })
    );
    this.brokerFn.addToRolePolicy(ssmKmsDecryptPolicy);
    grantAuditWrite(this.brokerFn);

    this.negotiatorFn = new lambda.Function(this, "NegotiatorFunction", {
      functionName: `${prefix}-negotiator`,
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: "index.handler",
      code: lambda.Code.fromAsset(agentDir("negotiator")),
      timeout: Duration.seconds(10),
      memorySize: 512,
      // Pure deterministic computation -- no external calls beyond its own audit write.
      environment: {
        AUDIT_TABLE_NAME: props.auditTable.tableName,
        // Score against the real catalogue's reference values (WP3.5 L6).
        SAGE_CATALOGUE: "v2",
      },
    });
    grantAuditWrite(this.negotiatorFn);

    this.reviewerFn = new lambda.Function(this, "ReviewerFunction", {
      functionName: `${prefix}-reviewer`,
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: "index.handler",
      code: lambda.Code.fromAsset(agentDir("reviewer")),
      // L22: the Reviewer reads the chosen services from MongoDB; a cold connection takes a few seconds.
      timeout: Duration.seconds(15),
      memorySize: 512,
      environment: {
        SNS_TOPIC_ARN: props.escalationTopic.topicArn,
        AUDIT_TABLE_NAME: props.auditTable.tableName,
        CATALOGUE_CHECK: "mongo",
      },
    });
    this.reviewerFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["ssm:GetParameter"],
        resources: [`arn:aws:ssm:${region}:${account}:parameter/sage/broker/MONGO_URI`],
      })
    );
    this.reviewerFn.addToRolePolicy(ssmKmsDecryptPolicy);
    props.escalationTopic.grantPublish(this.reviewerFn);
    grantAuditWrite(this.reviewerFn);

    // Shares Reviewer's dist bundle (same two-functions-from-one-asset pattern as
    // Explainer/EscalationExplainer below) -- Conductor calls this when Negotiator
    // finds zero eligible candidates, a failure mode that never reaches the main
    // Reviewer handler and so needs its own route to the same SNS escalation.
    const reviewerAsset = lambda.Code.fromAsset(agentDir("reviewer"));
    this.unsatisfiableEscalationFn = new lambda.Function(this, "UnsatisfiableEscalationFunction", {
      functionName: `${prefix}-unsatisfiable-escalation`,
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: "index.escalateUnsatisfiable",
      code: reviewerAsset,
      timeout: Duration.seconds(10),
      memorySize: 512,
      environment: {
        SNS_TOPIC_ARN: props.escalationTopic.topicArn,
        AUDIT_TABLE_NAME: props.auditTable.tableName,
      },
    });
    props.escalationTopic.grantPublish(this.unsatisfiableEscalationFn);
    grantAuditWrite(this.unsatisfiableEscalationFn);

    const explainerAsset = lambda.Code.fromAsset(agentDir("explainer"));

    this.explainerFn = new lambda.Function(this, "ExplainerFunction", {
      functionName: `${prefix}-explainer`,
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: "index.handler",
      code: explainerAsset,
      timeout: Duration.seconds(30),
      memorySize: 512,
      environment: {
        AUDIT_TABLE_NAME: props.auditTable.tableName,
      },
    });
    this.explainerFn.addToRolePolicy(groqSsmPolicy);
    this.explainerFn.addToRolePolicy(ssmKmsDecryptPolicy);
    grantAuditWrite(this.explainerFn);

    this.escalationExplainerFn = new lambda.Function(this, "EscalationExplainerFunction", {
      functionName: `${prefix}-escalation-explainer`,
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: "index.explainEscalation",
      code: explainerAsset,
      timeout: Duration.seconds(30),
      memorySize: 512,
      environment: {
        AUDIT_TABLE_NAME: props.auditTable.tableName,
      },
    });
    this.escalationExplainerFn.addToRolePolicy(groqSsmPolicy);
    this.escalationExplainerFn.addToRolePolicy(ssmKmsDecryptPolicy);
    grantAuditWrite(this.escalationExplainerFn);
  }
}
