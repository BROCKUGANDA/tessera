import 'dotenv/config';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import test from 'node:test';
import express from 'express';
import { pool } from '../../db/index.ts';
import { subscriptionAccessGate } from './subscriptionGate.ts';

const dbTestsEnabled = process.env['TESSERA_DB_TESTS'] === '1';

interface GateCallResult {
  status: number;
  code?: string;
}

test(
  'subscription gate: paused retains reads but blocks writes; active allows; lapsed hard-locks reads',
  { skip: !dbTestsEnabled },
  async () => {
    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const pausedOrg = `org_gate_p_${suffix}`;
    const activeOrg = `org_gate_a_${suffix}`;
    const lapsedOrg = `org_gate_l_${suffix}`;
    const orgs = [pausedOrg, activeOrg, lapsedOrg];

    let server: Server | null = null;
    try {
      for (const id of orgs) {
        await pool.query(`INSERT INTO organizations (id, slug, name, plan_tier) VALUES ($1, $1, $1, 'network')`, [id]);
      }
      const sub = (id: string, org: string, status: string, extra = '') =>
        pool.query(
          `INSERT INTO subscriptions (id, organization_id, plan_key, plan_name, status, seat_limit, seats_used${extra ? ', renews_at, cancel_at_period_end' : ''})
           VALUES ($1, $2, 'network', 'Network', $3, 10, 1${extra ? ", now() - interval '30 days', false" : ''})`,
          [`sub_${id}`, org, status],
        );
      await sub('p', pausedOrg, 'paused');
      await sub('a', activeOrg, 'active');
      await sub('l', lapsedOrg, 'cancelled', 'withDates');

      const app = express();
      app.use(express.json());
      app.use((req, _res, next) => {
        const org = String(req.header('x-test-org') ?? '');
        (req as unknown as { actor: unknown }).actor = {
          organizationId: org,
          userId: `usr_${org}`,
          role: 'org_admin',
          platformRole: 'user',
          isSandbox: false,
        };
        next();
      });
      app.use('/api/v1', subscriptionAccessGate);
      app.get('/api/v1/ping', (_req, res) => res.json({ ok: true }));
      app.post('/api/v1/ping', (_req, res) => res.json({ ok: true }));

      server = await new Promise<Server>((resolve) => {
        const httpServer = app.listen(0, '127.0.0.1');
        httpServer.once('listening', () => resolve(httpServer));
      });
      const { port } = server.address() as AddressInfo;

      const call = async (org: string, method: 'GET' | 'POST'): Promise<GateCallResult> => {
        const res = await fetch(`http://127.0.0.1:${port}/api/v1/ping`, {
          method,
          headers: { 'x-test-org': org },
        });
        let body: { code?: string } = {};
        try {
          body = (await res.json()) as { code?: string };
        } catch {
          /* empty */
        }
        return { status: res.status, code: body.code };
      };

      // Paused: reads pass (read-only retention), mutations are refused.
      const pausedGet = await call(pausedOrg, 'GET');
      assert.equal(pausedGet.status, 200, `paused GET should pass, got ${pausedGet.status}`);
      const pausedPost = await call(pausedOrg, 'POST');
      assert.equal(pausedPost.status, 403);
      assert.equal(pausedPost.code, 'SUBSCRIPTION_PAUSED');

      // Active: both verbs pass.
      assert.equal((await call(activeOrg, 'GET')).status, 200);
      assert.equal((await call(activeOrg, 'POST')).status, 200);

      // Cancelled beyond the period: hard lock even for reads.
      const lapsedGet = await call(lapsedOrg, 'GET');
      assert.equal(lapsedGet.status, 403);
      assert.equal(lapsedGet.code, 'UPGRADE_REQUIRED');
    } finally {
      if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
      await pool.query(`DELETE FROM organizations WHERE id = ANY($1::text[])`, [orgs]).catch(() => undefined);
    }
  },
);
