import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Lock } from 'lucide-react';
import { useAuth } from '../../lib/auth';
import { canManageBilling } from '../../domain/policyEngine';
import {
  PLAN_FEATURE_MIN_PLAN,
  effectivePlanFeatureAvailable,
  planFeatureAvailable,
  type PlanFeature,
} from '../../domain/entitlements';
import type { PlanKey } from '../../domain/billingAndTools';
import { Button, Surface } from '../ui';

const PLAN_LABELS: Record<PlanKey, string> = {
  free: 'Free',
  professional: 'Pro',
  team: 'Business',
  network: 'Network',
  enterprise: 'Enterprise',
};

const FEATURE_LABELS: Record<PlanFeature, string> = {
  csvVcardImport: 'CSV / vCard import',
  apiKeysWebhooks: 'API keys & signed webhooks',
  a2aGatewayAllowlist: 'Allowlisted A2A gateway',
  complianceWorkbench: 'Compliance readiness workbench',
  oidcSso: 'SSO & security',
  samlScim: 'SAML + SCIM provisioning',
  curatedSalonsReferrals: 'Curated salons & referrals',
};

export function PlanGate({ feature, children }: { feature: PlanFeature; children: ReactNode }) {
  const { me } = useAuth();
  const currentPlan = (me?.billingAccess?.effectivePlanKey ?? me?.organization?.planTier ?? 'free') as PlanKey;
  if (effectivePlanFeatureAvailable(currentPlan, feature, me?.billingAccess?.featureAccess)) return <>{children}</>;

  const requiredPlan = PLAN_FEATURE_MIN_PLAN[feature];
  const currentLabel = PLAN_LABELS[currentPlan] ?? currentPlan;
  const requiredLabel = PLAN_LABELS[requiredPlan] ?? requiredPlan;
  const featureLabel = FEATURE_LABELS[feature];
  const canBill = canManageBilling(me?.actor);
  const needsSales = requiredPlan === 'network' || requiredPlan === 'enterprise';
  const entitlementDisabled =
    me?.billingAccess?.featureAccess?.[feature] === false && planFeatureAvailable(currentPlan, feature);

  return (
    <Surface className="mx-auto my-8 max-w-xl space-y-4" padding="md">
      <div className="flex items-start gap-3">
        <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-line bg-surface-muted text-ink-muted">
          <Lock className="h-4 w-4" aria-hidden="true" />
        </span>
        <div className="space-y-1.5">
          <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-ink-muted">Plan entitlement</p>
          <h2 className="font-display text-2xl text-ink">{featureLabel} is available on {requiredLabel}.</h2>
          <p className="text-sm leading-relaxed text-ink-muted">
            {entitlementDisabled
              ? `This feature is included in your ${currentLabel} plan but is not enabled for this workspace. ${canBill ? 'Contact Tessera support to review this entitlement.' : 'Ask your workspace administrator to review access.'}`
              : `Your workspace is on the ${currentLabel} plan. Upgrade to ${requiredLabel} to unlock ${featureLabel.toLowerCase()}.`}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-line pt-4">
        {canBill ? (
          <Link to={needsSales ? '/contact' : '/org/billing'}>
            <Button variant="primary" size="sm">{needsSales ? 'Contact sales' : 'Review plans'}</Button>
          </Link>
        ) : (
          <p className="text-xs text-ink-muted">Ask your workspace administrator to upgrade this workspace.</p>
        )}
        <Link to="/pricing">
          <Button variant="secondary" size="sm">Compare plans</Button>
        </Link>
      </div>
    </Surface>
  );
}
