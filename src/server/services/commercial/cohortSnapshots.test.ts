import assert from 'node:assert/strict';
import test from 'node:test';
import { computeCohortRetention, estimateCohortChurn, grossMarginPercentFromEnv } from './cohortSnapshots.ts';

test('cohort retention is unavailable without snapshots and never estimated', () => {
  const result = computeCohortRetention([], new Date('2027-03-01T00:00:00.000Z'));
  assert.equal(result.available, false);
  assert.equal(result.nrrPercent, null);
  assert.equal(result.grrPercent, null);
  assert.match(result.note, /No cohort snapshots/);
});

test('cohort retention requires two consecutive closed months', () => {
  const rows = [
    { organizationId: 'org-a', periodStart: '2027-01-01T00:00:00.000Z', mrrUsdMinor: 10000 },
    { organizationId: 'org-a', periodStart: '2027-02-01T00:00:00.000Z', mrrUsdMinor: 12000 },
  ];
  // February is still open in mid-February: only January is closed.
  const open = computeCohortRetention(rows, new Date('2027-02-15T00:00:00.000Z'));
  assert.equal(open.available, false);
  assert.deepEqual(open.closedPeriods, ['2027-01']);
  assert.equal(open.nrrPercent, null);

  // Gap: January and March closed, February missing -> not computed across a gap.
  const gapped = computeCohortRetention([
    { organizationId: 'org-a', periodStart: '2027-01-01T00:00:00.000Z', mrrUsdMinor: 10000 },
    { organizationId: 'org-a', periodStart: '2027-03-01T00:00:00.000Z', mrrUsdMinor: 12000 },
  ], new Date('2027-04-01T00:00:00.000Z'));
  assert.equal(gapped.available, false);
  assert.match(gapped.note, /no consecutive closed-period pair/);
});

test('NRR includes expansion while GRR caps each workspace at baseline', () => {
  const result = computeCohortRetention([
    { organizationId: 'org-expanded', periodStart: '2027-01-01T00:00:00.000Z', mrrUsdMinor: 10000 },
    { organizationId: 'org-flat', periodStart: '2027-01-01T00:00:00.000Z', mrrUsdMinor: 10000 },
    { organizationId: 'org-churned', periodStart: '2027-01-01T00:00:00.000Z', mrrUsdMinor: 10000 },
    { organizationId: 'org-expanded', periodStart: '2027-02-01T00:00:00.000Z', mrrUsdMinor: 12000 },
    { organizationId: 'org-flat', periodStart: '2027-02-01T00:00:00.000Z', mrrUsdMinor: 10000 },
    // org-churned has no February row: treated as churned to zero.
    { organizationId: 'org-new', periodStart: '2027-02-01T00:00:00.000Z', mrrUsdMinor: 50000 },
  ], new Date('2027-03-01T00:00:00.000Z'));

  assert.equal(result.available, true);
  assert.equal(result.baselinePeriodStart, '2027-01-01T00:00:00.000Z');
  assert.equal(result.latestPeriodStart, '2027-02-01T00:00:00.000Z');
  assert.equal(result.cohortOrganizationCount, 3, 'workspaces first paying in February are not in the January cohort');
  assert.equal(result.baselineMrrUsdMinor, 30000);
  assert.equal(result.currentMrrUsdMinor, 22000);
  assert.equal(result.retainedMrrUsdMinor, 20000);
  assert.equal(result.nrrPercent, 73.3);
  assert.equal(result.grrPercent, 66.7);
  assert.equal(result.expandedOrganizationCount, 1);
  assert.equal(result.churnedOrganizationCount, 1);
  assert.equal(result.contractedOrganizationCount, 0);
});

test('churn estimate uses only the consecutive closed run and weights intervals by cohort size', () => {
  const rows = [
    ...['org-a', 'org-b', 'org-c', 'org-d'].map((organizationId) => ({ organizationId, periodStart: '2098-01-01T00:00:00.000Z', mrrUsdMinor: 10000 })),
    ...['org-a', 'org-b', 'org-c'].map((organizationId) => ({ organizationId, periodStart: '2098-02-01T00:00:00.000Z', mrrUsdMinor: 10000 })),
    ...['org-a', 'org-b', 'org-c'].map((organizationId) => ({ organizationId, periodStart: '2098-03-01T00:00:00.000Z', mrrUsdMinor: 10000 })),
    ...['org-a', 'org-b', 'org-c'].map((organizationId) => ({ organizationId, periodStart: '2098-04-01T00:00:00.000Z', mrrUsdMinor: 10000 })),
  ];
  const estimate = estimateCohortChurn(rows, new Date('2098-05-01T00:00:00.000Z'));
  assert.deepEqual(estimate.closedRunPeriods, ['2098-01', '2098-02', '2098-03', '2098-04']);
  assert.equal(estimate.spanDays, 90);
  assert.equal(estimate.intervalsUsed, 3);
  assert.equal(estimate.monthlyChurnPercent, 10, 'one churned workspace over 4+3+3 cohort-interval observations');
  assert.equal(estimate.averageLifetimeMonths, 10);

  const gapped = estimateCohortChurn([
    { organizationId: 'org-a', periodStart: '2098-01-01T00:00:00.000Z', mrrUsdMinor: 10000 },
    { organizationId: 'org-a', periodStart: '2098-02-01T00:00:00.000Z', mrrUsdMinor: 10000 },
    { organizationId: 'org-a', periodStart: '2098-04-01T00:00:00.000Z', mrrUsdMinor: 10000 },
  ], new Date('2098-05-01T00:00:00.000Z'));
  assert.deepEqual(gapped.closedRunPeriods, ['2098-04'], 'a missing month breaks the run; history across the gap is not mixed in');
  assert.equal(gapped.spanDays, 0);
  assert.equal(gapped.monthlyChurnPercent, null);
  assert.equal(gapped.averageLifetimeMonths, null);
});

test('gross margin policy is unset unless configured to a sane percent', () => {
  assert.equal(grossMarginPercentFromEnv({}), null);
  assert.equal(grossMarginPercentFromEnv({ ANALYTICS_GROSS_MARGIN_PERCENT: '80' }), 80);
  assert.equal(grossMarginPercentFromEnv({ ANALYTICS_GROSS_MARGIN_PERCENT: '80.5' }), 80.5);
  assert.equal(grossMarginPercentFromEnv({ ANALYTICS_GROSS_MARGIN_PERCENT: '0' }), null);
  assert.equal(grossMarginPercentFromEnv({ ANALYTICS_GROSS_MARGIN_PERCENT: '101' }), null);
  assert.equal(grossMarginPercentFromEnv({ ANALYTICS_GROSS_MARGIN_PERCENT: 'not-a-number' }), null);
});
