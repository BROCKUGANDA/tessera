import 'dotenv/config';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import test from 'node:test';
import express from 'express';
import { pool } from '../../db/index.ts';
import { tenantScope } from '../../db/tenant.ts';
import { createSupportAccessRouter } from './supportAccess.ts';

const dbTestsEnabled = process.env['TESSERA_DB_TESTS'] === '1';

interface GrantBody {
  grant?: { id: string; status: string; expiresAt?: string | null; approvedAt?: string | null; postReviewedAt?: string | null };
  status?: string;
  error?: string;
  code?: string;
}

test('SG-05 support access grants: request, two-person approval, scope/expiry enforcement, break-glass, customer decision, audit', { skip: !dbTestsEnabled }, async () => {
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const adminHomeOrgId = `org_test_sag_home_${suffix}`;
  const targetOrgId = `org_test_sag_target_${suffix}`;
  const otherOrgId = `org_test_sag_other_${suffix}`;
  const approver = { id: `usr_test_sag_app_${suffix}`, email: `sag-app-${suffix}@example.test` };
  const requesterA = { id: `usr_test_sag_reqa_${suffix}`, email: `sag-reqa-${suffix}@example.test` };
  const requesterX = { id: `usr_test_sag_reqx_${suffix}`, email: `sag-reqx-${suffix}@example.test` };
  const requesterW = { id: `usr_test_sag_reqw_${suffix}`, email: `sag-reqw-${suffix}@example.test` };
  const requesterE = { id: `usr_test_sag_reqe_${suffix}`, email: `sag-reqe-${suffix}@example.test` };
  const requesterC = { id: `usr_test_sag_reqc_${suffix}`, email: `sag-reqc-${suffix}@example.test` };
  const requesterD = { id: `usr_test_sag_reqd_${suffix}`, email: `sag-reqd-${suffix}@example.test` };
  const customerAdmin = { id: `usr_test_sag_cust_${suffix}`, email: `sag-cust-${suffix}@example.test` };
  const allUsers = [approver, requesterA, requesterX, requesterW, requesterE, requesterC, requesterD, customerAdmin];
  const allOrgs = [adminHomeOrgId, targetOrgId, otherOrgId];
  let server: Server | null = null;

  try {
    for (const orgId of allOrgs) {
      await pool.query(`INSERT INTO organizations (id, slug, name, plan_tier) VALUES ($1, $1, $1, 'team')`, [orgId]);
    }
    for (const user of allUsers) {
      await pool.query(
        `INSERT INTO users (id, uid, email, display_name, platform_role, status) VALUES ($1, $1, $2, $3, $4, 'active')`,
        [user.id, user.email, user.email, 'platform_admin'],
      );
    }
    await pool.query(`UPDATE users SET platform_role = 'user' WHERE id = $1`, [customerAdmin.id]);

    const actors: Record<string, Record<string, unknown>> = {
      requesterA: { organizationId: adminHomeOrgId, userId: requesterA.id, displayName: 'Requester A', email: requesterA.email, role: 'platform_admin', platformRole: 'platform_admin', isSandbox: false },
      requesterX: { organizationId: adminHomeOrgId, userId: requesterX.id, displayName: 'Requester X', email: requesterX.email, role: 'platform_admin', platformRole: 'platform_admin', isSandbox: false },
      requesterW: { organizationId: adminHomeOrgId, userId: requesterW.id, displayName: 'Requester W', email: requesterW.email, role: 'platform_admin', platformRole: 'platform_admin', isSandbox: false },
      requesterE: { organizationId: adminHomeOrgId, userId: requesterE.id, displayName: 'Requester E', email: requesterE.email, role: 'platform_admin', platformRole: 'platform_admin', isSandbox: false },
      requesterC: { organizationId: adminHomeOrgId, userId: requesterC.id, displayName: 'Requester C', email: requesterC.email, role: 'platform_admin', platformRole: 'platform_admin', isSandbox: false },
      requesterD: { organizationId: adminHomeOrgId, userId: requesterD.id, displayName: 'Requester D', email: requesterD.email, role: 'platform_admin', platformRole: 'platform_admin', isSandbox: false },
      approver: { organizationId: adminHomeOrgId, userId: approver.id, displayName: 'Approver', email: approver.email, role: 'platform_admin', platformRole: 'platform_admin', isSandbox: false },
      customerAdmin: { organizationId: targetOrgId, userId: customerAdmin.id, displayName: 'Customer Admin', email: customerAdmin.email, role: 'org_admin', platformRole: 'user', isSandbox: false },
    };

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      const key = String(req.headers['x-test-actor'] ?? '');
      const actor = actors[key];
      if (actor) (req as unknown as { actor: unknown }).actor = actor;
      next();
    });
    app.use(tenantScope());
    app.use('/api/v1', createSupportAccessRouter());
    server = await new Promise<Server>((resolve) => {
      const httpServer = app.listen(0, '127.0.0.1');
      httpServer.once('listening', () => resolve(httpServer));
    });
    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}/api/v1`;
    const call = async (path: string, method: string, actorKey: string, body?: unknown): Promise<{ status: number; body: GrantBody }> => {
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (actorKey) headers['x-test-actor'] = actorKey;
      const res = await fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      const parsed = await res.json() as GrantBody;
      return { status: res.status, body: parsed };
    };
    const requestGrant = (actorKey: string, extra: Record<string, unknown> = {}) => call('/platform/support-access/requests', 'POST', actorKey, {
      organizationId: targetOrgId,
      purpose: 'Investigate support ticket',
      scope: { mode: 'read' },
      ticketRef: `TICK-${suffix}`,
      ...extra,
    });

    // ── A. read grant lifecycle + enforcement ────────────────────────────────
    const unauth = await requestGrant('');
    assert.equal(unauth.status, 401, 'unauthenticated request is rejected');

    const createdA = await requestGrant('requesterA');
    assert.equal(createdA.status, 201, `request created: ${JSON.stringify(createdA.body)}`);
    const grantAId = createdA.body.grant!.id;

    const beforeApproval = await call(`/platform/support-access/orgs/${targetOrgId}/context`, 'GET', 'requesterA');
    assert.equal(beforeApproval.status, 403);
    assert.equal(beforeApproval.body.code, 'GRANT_NOT_ACTIVE');

    const selfApprove = await call(`/platform/support-access/requests/${grantAId}/approve`, 'POST', 'requesterA');
    assert.equal(selfApprove.status, 403);
    assert.equal(selfApprove.body.code, 'SELF_APPROVAL_DENIED');

    const approvedA = await call(`/platform/support-access/requests/${grantAId}/approve`, 'POST', 'approver');
    assert.equal(approvedA.status, 200, `approved: ${JSON.stringify(approvedA.body)}`);
    const expiresMs = Date.parse(approvedA.body.grant!.expiresAt!);
    const approvedMs = Date.parse(approvedA.body.grant!.approvedAt!);
    assert.ok(Math.abs(expiresMs - approvedMs - 4 * 3_600_000) < 5_000, 'default grant window is 4 hours');

    const readOk = await call(`/platform/support-access/orgs/${targetOrgId}/context`, 'GET', 'requesterA');
    assert.equal(readOk.status, 200, `grant-gated read: ${JSON.stringify(readOk.body)}`);

    const writeDenied = await call(`/platform/support-access/orgs/${targetOrgId}/notes`, 'POST', 'requesterA', { note: 'should not land' });
    assert.equal(writeDenied.status, 403);
    assert.equal(writeDenied.body.code, 'GRANT_SCOPE_INSUFFICIENT');

    const otherOrgRead = await call(`/platform/support-access/orgs/${otherOrgId}/context`, 'GET', 'requesterA');
    assert.equal(otherOrgRead.status, 403);
    assert.equal(otherOrgRead.body.code, 'GRANT_REQUIRED', 'a grant never authorises another organization');

    const revokedA = await call(`/platform/support-access/grants/${grantAId}/revoke`, 'POST', 'approver');
    assert.equal(revokedA.status, 200);
    const afterRevoke = await call(`/platform/support-access/orgs/${targetOrgId}/context`, 'GET', 'requesterA');
    assert.equal(afterRevoke.status, 403);
    assert.equal(afterRevoke.body.code, 'GRANT_REVOKED');

    // ── X. DB-level two-person constraint + expiry enforcement ───────────────
    const createdX = await requestGrant('requesterX');
    const grantXId = createdX.body.grant!.id;
    await assert.rejects(
      pool.query(
        `UPDATE support_access_grants SET status = 'active', approved_by_user_id = $2, approved_at = now(), expires_at = now() + interval '1 hour' WHERE id = $1`,
        [grantXId, requesterX.id],
      ),
      /chk_support_access_grants_two_person/,
      'non-emergency self-approval is rejected by the database constraint',
    );
    const approvedX = await call(`/platform/support-access/requests/${grantXId}/approve`, 'POST', 'approver');
    assert.equal(approvedX.status, 200);
    // Backdate the whole approved window so the row is a legitimately elapsed grant
    // (the DB CHECK forbids an active row whose expires_at precedes approved_at).
    await pool.query(`UPDATE support_access_grants SET approved_at = now() - interval '2 hours', expires_at = now() - interval '1 minute' WHERE id = $1`, [grantXId]);
    const expiredRead = await call(`/platform/support-access/orgs/${targetOrgId}/context`, 'GET', 'requesterX');
    assert.equal(expiredRead.status, 403);
    assert.equal(expiredRead.body.code, 'GRANT_EXPIRED');

    // ── W. explicit write scope ───────────────────────────────────────────────
    const createdW = await requestGrant('requesterW', { scope: { mode: 'write' }, durationHours: 1 });
    const grantWId = createdW.body.grant!.id;
    assert.equal((await call(`/platform/support-access/requests/${grantWId}/approve`, 'POST', 'approver')).status, 200);
    const noteOk = await call(`/platform/support-access/orgs/${targetOrgId}/notes`, 'POST', 'requesterW', { note: 'Contacted customer admin.' });
    assert.equal(noteOk.status, 201, `write grant allows write: ${JSON.stringify(noteOk.body)}`);
    const readViaWrite = await call(`/platform/support-access/orgs/${targetOrgId}/context`, 'GET', 'requesterW');
    assert.equal(readViaWrite.status, 200, 'write scope also permits reads');

    // ── E. break-glass: incident ref, 2h cap, self-approval, post-hoc review ──
    const noIncident = await requestGrant('requesterE', { emergency: true });
    assert.equal(noIncident.status, 400);
    assert.equal(noIncident.body.code, 'INCIDENT_REF_REQUIRED');
    const tooLong = await requestGrant('requesterE', { emergency: true, incidentRef: 'INC-42', durationHours: 3 });
    assert.equal(tooLong.status, 400);
    const createdE = await requestGrant('requesterE', { emergency: true, incidentRef: 'INC-42' });
    assert.equal(createdE.status, 201, `break-glass created: ${JSON.stringify(createdE.body)}`);
    const grantEId = createdE.body.grant!.id;
    const selfApprovedE = await call(`/platform/support-access/requests/${grantEId}/approve`, 'POST', 'requesterE');
    assert.equal(selfApprovedE.status, 200, 'declared emergency may be single-party approved');
    assert.ok(Math.abs(Date.parse(selfApprovedE.body.grant!.expiresAt!) - Date.parse(selfApprovedE.body.grant!.approvedAt!) - 2 * 3_600_000) < 5_000, 'break-glass window is 2 hours');

    const blockedEmergency = await requestGrant('requesterE', { emergency: true, incidentRef: 'INC-43' });
    assert.equal(blockedEmergency.status, 409);
    assert.equal(blockedEmergency.body.code, 'EMERGENCY_REVIEW_PENDING');

    const reviewNonEmergency = await call(`/platform/support-access/grants/${grantWId}/post-review`, 'POST', 'approver');
    assert.equal(reviewNonEmergency.status, 400);
    assert.equal(reviewNonEmergency.body.code, 'NOT_EMERGENCY_GRANT');
    const reviewedE = await call(`/platform/support-access/grants/${grantEId}/post-review`, 'POST', 'approver');
    assert.equal(reviewedE.status, 200);
    assert.ok(reviewedE.body.grant!.postReviewedAt, 'post-hoc review recorded');
    const nextEmergency = await requestGrant('requesterE', { emergency: true, incidentRef: 'INC-43' });
    assert.equal(nextEmergency.status, 201, 'new emergency request allowed after post-hoc review');

    // ── C. customer visibility + customer denial blocks access ────────────────
    const createdC = await requestGrant('requesterC');
    const grantCId = createdC.body.grant!.id;
    assert.equal((await call(`/platform/support-access/requests/${grantCId}/approve`, 'POST', 'approver')).status, 200);
    const visibility = await call('/org/support-access', 'GET', 'customerAdmin');
    assert.equal(visibility.status, 200);
    const visibleIds = ((visibility.body as unknown as { grants?: Array<{ id: string }> }).grants ?? []).map((g) => g.id);
    assert.ok(visibleIds.includes(grantCId), 'customer admin sees active support access');
    const denyDecision = await call(`/org/support-access/${grantCId}/decision`, 'POST', 'customerAdmin', { decision: 'denied' });
    assert.equal(denyDecision.status, 200);
    const afterCustomerDeny = await call(`/platform/support-access/orgs/${targetOrgId}/context`, 'GET', 'requesterC');
    assert.equal(afterCustomerDeny.status, 403);
    assert.equal(afterCustomerDeny.body.code, 'GRANT_CUSTOMER_DENIED');

    // ── D. deactivated requester cannot use an active grant ──────────────────
    const createdD = await requestGrant('requesterD');
    const grantDId = createdD.body.grant!.id;
    assert.equal((await call(`/platform/support-access/requests/${grantDId}/approve`, 'POST', 'approver')).status, 200);
    await pool.query(`UPDATE users SET status = 'deactivated' WHERE id = $1`, [requesterD.id]);
    const afterDeactivation = await call(`/platform/support-access/orgs/${targetOrgId}/context`, 'GET', 'requesterD');
    assert.equal(afterDeactivation.status, 403);
    assert.equal(afterDeactivation.body.code, 'GRANT_REVOKED');

    // ── Quarterly review export + audit trail ─────────────────────────────────
    const review = await call('/platform/support-access/review', 'GET', 'approver');
    assert.equal(review.status, 200);
    const reviewBody = review.body as unknown as {
      platformAdmins: Array<{ id: string }>;
      grants: Array<{ id: string; effectiveStatus: string }>;
      breakGlassUses: Array<{ id: string }>;
      expiredButUnrevoked: Array<{ id: string }>;
      unreviewedEmergencies: Array<{ id: string }>;
    };
    assert.ok(reviewBody.platformAdmins.some((u) => u.id === approver.id));
    assert.ok(reviewBody.breakGlassUses.some((g) => g.id === grantEId));
    assert.ok(reviewBody.expiredButUnrevoked.some((g) => g.id === grantXId), 'expired-but-unrevoked grants are surfaced');
    assert.ok(reviewBody.unreviewedEmergencies.some((g) => g.id === nextEmergency.body.grant!.id));

    // Grant lifecycle events land under the target organization; the quarterly review
    // export is a platform-level action recorded under the acting admin's own organization.
    const audit = await pool.query(
      `SELECT action, resource_id FROM audit_events WHERE organization_id = ANY($1::text[]) AND action LIKE 'platform.support_access%'`,
      [allOrgs],
    );
    const actions = new Set(audit.rows.map((r) => r.action as string));
    for (const expected of [
      'platform.support_access_requested',
      'platform.support_access_approved',
      'platform.support_access_revoked',
      'platform.support_access_post_reviewed',
      'platform.support_access_org_read',
      'platform.support_access_org_write',
      'platform.support_access_org_note',
      'platform.support_access_review_exported',
    ]) {
      assert.ok(actions.has(expected), `audit action ${expected} emitted`);
    }
    assert.ok(audit.rows.some((r) => r.action === 'platform.support_access_org_read' && r.resource_id === grantAId));
  } finally {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    await pool.query(`DELETE FROM organizations WHERE id = ANY($1::text[])`, [allOrgs]).catch(() => undefined);
    await pool.query(`DELETE FROM users WHERE id = ANY($1::text[])`, [allUsers.map((u) => u.id)]).catch(() => undefined);
  }
});
