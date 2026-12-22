export type HealthAlertAction = 'none' | 'alert' | 'recovered';

export interface HealthAlertState {
  consecutiveFailures: number;
  alertActive: boolean;
  lastAlertAt: number | null;
}

export const INITIAL_HEALTH_ALERT_STATE: HealthAlertState = {
  consecutiveFailures: 0,
  alertActive: false,
  lastAlertAt: null,
};

export interface HealthAlertOptions {
  failureThreshold?: number;
  cooldownMs?: number;
}

/** Pure transition function for the in-process health monitor (unit-testable). */
export function nextHealthAlertState(
  previous: HealthAlertState,
  probeOk: boolean,
  nowMs: number,
  options: HealthAlertOptions = {},
): { state: HealthAlertState; action: HealthAlertAction } {
  const failureThreshold = Math.max(1, options.failureThreshold ?? 3);
  const cooldownMs = Math.max(0, options.cooldownMs ?? 30 * 60_000);

  if (probeOk) {
    return {
      state: { consecutiveFailures: 0, alertActive: false, lastAlertAt: previous.lastAlertAt },
      action: previous.alertActive ? 'recovered' : 'none',
    };
  }

  const consecutiveFailures = previous.consecutiveFailures + 1;
  const dueForAlert =
    consecutiveFailures >= failureThreshold &&
    (!previous.alertActive || previous.lastAlertAt === null || nowMs - previous.lastAlertAt >= cooldownMs);

  return {
    state: {
      consecutiveFailures,
      alertActive: previous.alertActive || dueForAlert,
      lastAlertAt: dueForAlert ? nowMs : previous.lastAlertAt,
    },
    action: dueForAlert ? 'alert' : 'none',
  };
}
