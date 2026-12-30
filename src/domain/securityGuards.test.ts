import assert from 'node:assert/strict';
import test from 'node:test';
import { externalParticipantAllowed } from './securityGuards.ts';

test('external participant is restricted to own proposal surface and privacy (R3-F-06)', () => {
  assert.equal(externalParticipantAllowed('GET', '/api/v1/me'), true);
  assert.equal(externalParticipantAllowed('GET', '/api/v1/introductions'), true);
  assert.equal(externalParticipantAllowed('GET', '/api/v1/introductions/int_1'), true);
  assert.equal(externalParticipantAllowed('POST', '/api/v1/introductions/int_1/approve'), true);
  assert.equal(externalParticipantAllowed('POST', '/api/v1/introductions/int_1/messages'), true);
  assert.equal(externalParticipantAllowed('GET', '/api/v1/privacy/overview'), true);

  assert.equal(externalParticipantAllowed('GET', '/api/v1/network'), false);
  assert.equal(externalParticipantAllowed('GET', '/api/v1/exports/contacts.csv'), false);
  assert.equal(externalParticipantAllowed('GET', '/api/v1/org/members'), false);
  assert.equal(externalParticipantAllowed('POST', '/api/v1/introductions'), false);
  assert.equal(externalParticipantAllowed('PATCH', '/api/v1/agents/agt_1'), false);
  assert.equal(externalParticipantAllowed('DELETE', '/api/v1/relationships/rel_1'), false);
});
