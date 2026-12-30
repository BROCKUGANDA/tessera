import 'dotenv/config';
import assert from 'node:assert/strict';
import test from 'node:test';
import { eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import { executeMcpTool } from './mcpLayer.ts';

const dbTestsEnabled = process.env['TESSERA_DB_TESTS'] === '1';

test(
  'agent task budget is enforced before an MCP tool call executes (R3-E-02)',
  { skip: !dbTestsEnabled },
  async () => {
    const [agent] = await db
      .select({
        id: s.agents.id,
        organizationId: s.agents.organizationId,
        ownerUserId: s.agents.ownerUserId,
        budget: s.agents.monthlyTaskBudget,
        used: s.agents.tasksUsedThisMonth,
        updatedAt: s.agents.updatedAt,
      })
      .from(s.agents)
      .limit(1);
    if (!agent) return;
    try {
      await db
        .update(s.agents)
        .set({ tasksUsedThisMonth: agent.budget, updatedAt: new Date() })
        .where(eq(s.agents.id, agent.id));
      const outcome = await executeMcpTool({
        toolKey: 'internal_graph_search',
        agentId: agent.id,
        userId: agent.ownerUserId,
        organizationId: agent.organizationId,
        actorRole: 'org_admin',
        actorLabel: 'Budget Test Admin',
        query: 'budget probe',
      });
      assert.equal(outcome.ok, false);
      assert.equal(outcome.status, 429);
      assert.equal(outcome.code, 'BUDGET_EXCEEDED');
    } finally {
      await db
        .update(s.agents)
        .set({ tasksUsedThisMonth: agent.used, updatedAt: agent.updatedAt })
        .where(eq(s.agents.id, agent.id));
    }
  },
);
