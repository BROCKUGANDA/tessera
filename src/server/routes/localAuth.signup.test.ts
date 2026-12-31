import 'dotenv/config';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import express from 'express';
import { eq, sql } from 'drizzle-orm';
import { createLocalAuthRouter } from './localAuth.ts';
import { withSystemDb } from '../../db/index.ts';
import * as s from '../../db/schema.ts';

const dbTestsEnabled = process.env['TESSERA_DB_TESTS'] === '1';

test(
  'sign-up returns the same accepted response for new and existing emails (R3-B-11)',
  { skip: !dbTestsEnabled },
  async () => {
    const email = `b11_${Date.now()}_${Math.random().toString(36).slice(2)}@example.test`;
    const app = express();
    app.use(express.json());
    app.use('/api/public/auth', createLocalAuthRouter());
    const server = app.listen(0);
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    const { port } = server.address() as AddressInfo;
    const post = () =>
      fetch(`http://127.0.0.1:${port}/api/public/auth/sign-up`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ fullName: 'B11 Probe', email, password: 'CorrectHorseBattery9!', accountType: 'individual', ref: '' }),
      });
    const signIn = () =>
      fetch(`http://127.0.0.1:${port}/api/public/auth/sign-in`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password: 'CorrectHorseBattery9!', ref: '' }),
      });

    try {
      const first = await post();
      const firstBody = await first.json();
      const second = await post();
      const secondBody = await second.json();

      assert.equal(first.status, 202);
      assert.equal(second.status, 202);
      assert.deepEqual(firstBody, secondBody);
      assert.equal('token' in firstBody, false);

      const beforeVerify = await signIn();
      const beforeVerifyBody = await beforeVerify.json();
      assert.equal(beforeVerify.status, 403);
      assert.equal(beforeVerifyBody.code, 'EMAIL_NOT_VERIFIED');
    } finally {
      (server as unknown as { closeAllConnections?: () => void }).closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await withSystemDb(async (sys) => {
        const [user] = await sys
          .select({ id: s.users.id, orgId: s.users.activeOrganizationId })
          .from(s.users)
          .where(sql`lower(${s.users.email}) = ${email}`)
          .limit(1);
        if (!user) return;
        if (user.orgId) await sys.delete(s.organizations).where(eq(s.organizations.id, user.orgId));
        await sys.delete(s.users).where(eq(s.users.id, user.id));
      }).catch((err) => console.error('B-11 cleanup failed:', err instanceof Error ? err.message : err));
    }
  },
);
