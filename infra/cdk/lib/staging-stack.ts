import { Construct } from "constructs";
import { Stack, StackProps, CfnOutput } from "aws-cdk-lib";
import { DataConstruct } from "./data-construct";
import { AgentsConstruct } from "./agents-construct";

/**
 * L31: a load-test copy of the agent Lambdas. Same code as production, but every function is
 * named sage-staging-*, writes to its own staging_* tables and topic, and runs with stub
 * models (LLM_MODE=stub), so a test at 25 to 50 req/s uses no language-model quota and never
 * touches the live system. There is no Conductor EC2 or API: a local Conductor in Lambda mode
 * drives these functions (see docs/STAGING.md). It reads the same Qdrant and MongoDB free
 * clusters as production. Synthesised only with `-c staging=1`; destroy it after the test.
 */
export class SageStagingStack extends Stack {
  constructor(scope: Construct, id: string, props?: StackProps) {
    super(scope, id, props);
    const data = new DataConstruct(this, "Data", { tablePrefix: "staging_", topicPrefix: "sage-staging" });
    const agents = new AgentsConstruct(this, "Agents", {
      escalationTopic: data.escalationTopic,
      auditTable: data.auditTable,
      intentCacheTable: data.intentCacheTable,
      namePrefix: "sage-staging",
    });
    for (const fn of [
      agents.inputGuardFn, agents.intentFn, agents.brokerFn, agents.negotiatorFn,
      agents.reviewerFn, agents.unsatisfiableEscalationFn, agents.explainerFn, agents.escalationExplainerFn,
    ]) fn.addEnvironment("LLM_MODE", "stub");
    new CfnOutput(this, "AuditTableName", { value: data.auditTable.tableName });
    new CfnOutput(this, "PausedRequestsTableName", { value: data.pausedRequestsTable.tableName });
  }
}
