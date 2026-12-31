import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, RefreshCw } from 'lucide-react';
import { apiJson } from '../../lib/firebase';
import { BILLING_PLANS, PUBLIC_PLAN_KEYS, formatCurrencyMinor, type PlanKey } from '../../domain/billingAndTools';
import { Alert, Button, Field, Input, PageHeader, Select, Skeleton, StatusLine, Surface, useToast } from '../../components/ui';

interface Overview {
  plans: Array<{ key: string; name: string; active: boolean; isPublic: boolean }>;
  versions: Array<{ id: string; planKey: string; version: number; monthlyPriceUsd: number | null; active: boolean }>;
  publicPlans?: Array<{ key: string; name: string; monthlyUsd: number | null; includedSeats: number }>;
  subscriptions: Array<{ id: string; organizationId: string; planKey: string; planName: string; status: string; monthlyPriceUsd: number; renewsAt: string | null }>;
  invoices: Array<{ id: string; invoiceNumber: string; organizationId: string; amountMinor: number; currency: string; status: string; issuedAt: string }>;
  wallets: Array<{ organizationId: string; purchasedBalance: number; promotionalBalance: number; grantedBalance: number }>;
  dunning: Array<{ id: string; organizationId: string; attemptNo: number; status: string; scheduledAt: string }>;
  ledger: Array<{ id: string; organizationId: string; account: string; debitMinor: number; creditMinor: number; currency: string; createdAt: string }>;
  webhooks: Array<{ id: string; providerKey: string; eventType: string; status: string; createdAt: string }>;
  creditPackages: Array<{ id: string; name: string; credits: number; priceMinor: number; currency: string; active: boolean }>;
  taxConfigurations: Array<{ id: string; countryCode: string; region: string; taxName: string; ratePercent: string; active: boolean }>;
  coupons: Array<{ id: string; code: string; discountPercent: number; active: boolean; redemptionCount: number }>;
  adjustments: Array<{ id: string; organizationId: string; kind: string; status: string; amountMinor: number; currency: string; createdAt: string }>;
  enterpriseContracts: Array<{ id: string; organizationId: string; contractNumber: string; status: string; startAt: string; endAt: string; billingCycle: string; currency: string; customPriceMinor: number }>;
  partners: Array<{ id: string; name: string; type: string; status: string; commissionPercent: number; payoutTerms: string }>;
  marketplaceListings: Array<{ id: string; providerKey: string; name: string; pricingModel: string; priceMinor: number; currency: string; status: string }>;
  partnerCommissions: Array<{ id: string; partnerId: string; organizationId: string | null; amountMinor: number; currency: string; status: string }>;
  partnerPayouts: Array<{ id: string; partnerId: string; amountMinor: number; currency: string; status: string; reference: string }>;
  marketplacePurchases: Array<{ id: string; organizationId: string; listingId: string; status: string; createdAt: string }>;
  provider: { paystackConfigured: boolean; paystackMode: string };
}

const TABS = [
  { key: 'overview', label: 'Overview' },
  { key: 'plans', label: 'Plans & Pricing' },
  { key: 'subscriptions', label: 'Subscriptions' },
  { key: 'invoices', label: 'Invoices & Refunds' },
  { key: 'credits', label: 'Credits' },
  { key: 'tax', label: 'Tax & Coupons' },
  { key: 'enterprise', label: 'Enterprise Contracts' },
  { key: 'partners', label: 'Partners' },
  { key: 'marketplace', label: 'Marketplace' },
  { key: 'operations', label: 'Dunning & Webhooks' },
  { key: 'ledger', label: 'Ledger' },
];

export function CommercialAdminPage() {
  const params = useParams<{ section?: string }>();
  const section = TABS.some((t) => t.key === params.section) ? params.section! : 'overview';
  const { pushToast } = useToast();
  const [data, setData] = useState<Overview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [grant, setGrant] = useState({ organizationId: '', category: 'granted', amount: '100', reason: '', expiresAt: '' });
  const [mfaCode, setMfaCode] = useState('');
  const [tax, setTax] = useState({ id: '', countryCode: 'NG', region: '', taxName: 'VAT', ratePercent: '7.5', inclusive: 'false' });
  const [coupon, setCoupon] = useState({ code: '', description: '', discountPercent: '10', maxRedemptions: '100' });
  const [contract, setContract] = useState({ organizationId: '', startAt: '', endAt: '', billingCycle: 'annual', currency: 'USD', customPriceMinor: '0', paymentTermsDays: '30', purchaseOrderRef: '', activate: false, featuresJson: '[]' });
  const [partner, setPartner] = useState({ name: '', type: 'referral', commissionPercent: '10', payoutTerms: '' });
  const [listing, setListing] = useState({ providerKey: '', name: '', description: '', pricingModel: 'one_time', priceMinor: '0', currency: 'USD', status: 'pending' });
  const [versionForm, setVersionForm] = useState({
    planKey: 'network' as PlanKey,
    monthlyPriceUsd: '1400',
    annualDiscountPercent: '20',
    includedSeats: '50',
    extraSeatMonthlyUsd: '28',
    maxExtraSeats: '150',
    trialDays: '0',
    reason: '',
    featuresJson: '[]',
  });
  const [savingVersion, setSavingVersion] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await apiJson<Overview>('/api/v1/platform/commercial/overview'));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load commercial operations.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const submitGrant = async () => {
    try {
      await apiJson('/api/v1/platform/commercial/credit-grants', {
        method: 'POST',
        headers: { 'x-mfa-step-up': mfaCode },
        body: JSON.stringify({
          organizationId: grant.organizationId,
          category: grant.category,
          amount: Number(grant.amount),
          reason: grant.reason,
          expiresAt: grant.expiresAt ? new Date(grant.expiresAt).toISOString() : null,
          idempotencyKey: `admin-grant:${grant.organizationId}:${Date.now()}`,
        }),
      });
      pushToast('Credits granted.', 'ok');
      await load();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Credit grant failed.', 'danger');
    }
  };

  const submitTax = async () => {
    try {
      await apiJson(`/api/v1/platform/commercial/tax/${encodeURIComponent(tax.id || `tax_${tax.countryCode.toLowerCase()}_${tax.region || 'default'}`)}`, {
        method: 'PUT',
        body: JSON.stringify({
          countryCode: tax.countryCode,
          region: tax.region,
          taxName: tax.taxName,
          ratePercent: Number(tax.ratePercent),
          inclusive: tax.inclusive === 'true',
          active: true,
        }),
      });
      pushToast('Tax configuration saved.', 'ok');
      await load();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Tax save failed.', 'danger');
    }
  };

  const submitContract = async () => {
    try {
      const features = JSON.parse(contract.featuresJson || '[]') as unknown;
      await apiJson('/api/v1/platform/commercial/contracts', {
        method: 'POST',
        body: JSON.stringify({
          organizationId: contract.organizationId,
          startAt: new Date(contract.startAt).toISOString(),
          endAt: new Date(contract.endAt).toISOString(),
          billingCycle: contract.billingCycle,
          currency: contract.currency,
          customPriceMinor: Number(contract.customPriceMinor),
          paymentTermsDays: Number(contract.paymentTermsDays),
          purchaseOrderRef: contract.purchaseOrderRef,
          activate: contract.activate,
          features,
        }),
      });
      pushToast(contract.activate ? 'Enterprise contract activated.' : 'Enterprise contract draft created.', 'ok');
      await load();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Enterprise contract failed.', 'danger');
    }
  };

  const submitPartner = async () => {
    try {
      await apiJson('/api/v1/platform/commercial/partners', {
        method: 'POST',
        body: JSON.stringify({
          name: partner.name,
          type: partner.type,
          commissionPercent: Number(partner.commissionPercent),
          payoutTerms: partner.payoutTerms,
        }),
      });
      pushToast('Partner created.', 'ok');
      await load();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Partner creation failed.', 'danger');
    }
  };

  const submitListing = async () => {
    try {
      await apiJson('/api/v1/platform/commercial/marketplace/listings', {
        method: 'POST',
        body: JSON.stringify({
          providerKey: listing.providerKey,
          name: listing.name,
          description: listing.description,
          pricingModel: listing.pricingModel,
          priceMinor: Number(listing.priceMinor),
          currency: listing.currency,
          status: listing.status,
        }),
      });
      pushToast('Marketplace listing created.', 'ok');
      await load();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Listing creation failed.', 'danger');
    }
  };

  const approveListing = async (listingId: string) => {
    try {
      await apiJson(`/api/v1/platform/commercial/marketplace/listings/${listingId}/approve`, { method: 'POST' });
      pushToast('Marketplace listing approved.', 'ok');
      await load();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Listing approval failed.', 'danger');
    }
  };

  const submitCoupon = async () => {
    try {
      await apiJson('/api/v1/platform/commercial/coupons', {
        method: 'POST',
        body: JSON.stringify({
          code: coupon.code,
          description: coupon.description,
          discountPercent: Number(coupon.discountPercent),
          maxRedemptions: Number(coupon.maxRedemptions),
        }),
      });
      pushToast('Coupon created.', 'ok');
      await load();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Coupon creation failed.', 'danger');
    }
  };

  const updatePlan = async (key: string, patch: { isPublic?: boolean; active?: boolean }) => {
    try {
      await apiJson(`/api/v1/platform/commercial/plans/${encodeURIComponent(key)}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      pushToast('Plan updated.', 'ok');
      await load();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Plan update failed.', 'danger');
    }
  };

  const selectVersionPlan = (key: PlanKey) => {
    const plan = BILLING_PLANS[key];
    setVersionForm({
      planKey: key,
      monthlyPriceUsd: plan.monthlyUsd == null ? '' : String(plan.monthlyUsd),
      annualDiscountPercent: key === 'free' || key === 'enterprise' ? '0' : '20',
      includedSeats: String(plan.includedSeats),
      extraSeatMonthlyUsd: String(plan.extraSeatMonthlyUsd),
      maxExtraSeats: String(plan.maxExtraSeats),
      trialDays: key === 'professional' ? '2' : '0',
      reason: '',
      featuresJson: '[]',
    });
  };

  const submitPlanVersion = async () => {
    if (versionForm.reason.trim().length < 3) {
      pushToast('Provide a reason for the new plan version.', 'danger');
      return;
    }
    let features: unknown;
    try {
      features = JSON.parse(versionForm.featuresJson || '[]');
    } catch {
      pushToast('Features must be valid JSON.', 'danger');
      return;
    }
    if (!Array.isArray(features)) {
      pushToast('Features must be a JSON array.', 'danger');
      return;
    }
    const monthlyRaw = versionForm.monthlyPriceUsd.trim();
    const monthlyPriceUsd = monthlyRaw === '' ? null : Number(monthlyRaw);
    const nums = {
      annualDiscountPercent: Number(versionForm.annualDiscountPercent),
      includedSeats: Number(versionForm.includedSeats),
      extraSeatMonthlyUsd: Number(versionForm.extraSeatMonthlyUsd),
      maxExtraSeats: Number(versionForm.maxExtraSeats),
      trialDays: Number(versionForm.trialDays),
    };
    if ((monthlyPriceUsd != null && !Number.isFinite(monthlyPriceUsd)) || Object.values(nums).some((n) => !Number.isFinite(n))) {
      pushToast('Plan version numbers must be valid.', 'danger');
      return;
    }
    setSavingVersion(true);
    try {
      await apiJson(`/api/v1/platform/commercial/plans/${encodeURIComponent(versionForm.planKey)}/versions`, {
        method: 'POST',
        body: JSON.stringify({
          planKey: versionForm.planKey,
          monthlyPriceUsd,
          ...nums,
          reason: versionForm.reason.trim(),
          features,
        }),
      });
      pushToast('Plan version created.', 'ok');
      await load();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Plan version creation failed.', 'danger');
    } finally {
      setSavingVersion(false);
    }
  };

  if (loading) return <div className="space-y-4"><Skeleton className="h-24 w-full" /><Skeleton className="h-80 w-full" /></div>;
  if (error || !data) return <Alert tone="danger" title="Commercial operations unavailable">{error || 'Unable to load.'}</Alert>;

  const activeSubs = data.subscriptions.filter((s) => s.status === 'active');
  const mrr = activeSubs.reduce((sum, s) => sum + s.monthlyPriceUsd, 0);
  const outstanding = data.invoices.filter((i) => i.status !== 'paid' && i.status !== 'void').reduce((sum, i) => sum + Number(i.amountMinor), 0);
  const creditLiability = data.wallets.reduce((sum, w) => sum + w.purchasedBalance + w.promotionalBalance + w.grantedBalance, 0);

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Platform Operations"
        title="Commercial Control Centre"
        description="Plans, subscriptions, invoices, credits, tax, dunning, webhooks and the financial ledger."
        actions={<div className="flex gap-2"><Link to="/platform/tenants"><Button variant="secondary" size="sm"><ArrowLeft className="h-3.5 w-3.5" /> Tenants</Button></Link><Button size="sm" variant="secondary" onClick={() => void load()}><RefreshCw className="h-3.5 w-3.5" /> Refresh</Button></div>}
      />
      <nav aria-label="Commercial sections" className="flex flex-wrap gap-2">
        {TABS.map((tab) => <Link key={tab.key} to={`/platform/commercial/${tab.key}`}><Button size="sm" variant={section === tab.key ? 'primary' : 'secondary'}>{tab.label}</Button></Link>)}
      </nav>

      {section === 'overview' && (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Surface><p className="text-xs text-ink-muted">Active subscriptions</p><p className="font-mono text-2xl">{activeSubs.length}</p></Surface>
            <Surface><p className="text-xs text-ink-muted">Monthly recurring revenue</p><p className="font-mono text-2xl">${mrr.toLocaleString()}</p></Surface>
            <Surface><p className="text-xs text-ink-muted">Outstanding invoices</p><p className="font-mono text-2xl">{formatCurrencyMinor(outstanding, 'USD')}</p></Surface>
            <Surface><p className="text-xs text-ink-muted">Credit liability</p><p className="font-mono text-2xl">{creditLiability.toLocaleString()}</p></Surface>
          </div>
          <Surface className="space-y-2"><h2 className="text-sm font-semibold">Provider status</h2><StatusLine tone={data.provider.paystackConfigured ? 'ok' : 'warn'} label={data.provider.paystackConfigured ? `Paystack ${data.provider.paystackMode}` : 'Paystack not configured'} /><p className="text-xs text-ink-muted">Provider credentials are environment secrets; this console never displays them.</p></Surface>
        </>
      )}

      {section === 'plans' && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Surface className="space-y-2">
            <h2 className="text-sm font-semibold">Plans</h2>
            {data.plans.map((p) => (
              <div key={p.key} className="flex flex-wrap items-center justify-between gap-2 border-b border-line py-2 text-xs last:border-0">
                <span>{p.name} ({p.key})</span>
                <span className="flex items-center gap-2">
                  <span>{p.isPublic ? 'Public' : 'Hidden'} · {p.active ? 'Active' : 'Inactive'}</span>
                  <Button size="sm" variant="secondary" onClick={() => void updatePlan(p.key, { isPublic: !p.isPublic })}>
                    {p.isPublic ? 'Hide' : 'Publish'}
                  </Button>
                  <Button size="sm" variant="secondary" onClick={() => void updatePlan(p.key, { active: !p.active })}>
                    {p.active ? 'Disable' : 'Enable'}
                  </Button>
                </span>
              </div>
            ))}
            {data.publicPlans && (
              <p className="pt-1 text-[11px] text-ink-muted">
                Public catalog: {data.publicPlans.map((p) => `${p.name}${p.monthlyUsd == null ? ' (custom)' : p.monthlyUsd === 0 ? ' (free)' : ` $${p.monthlyUsd}/mo`}`).join(' · ')}
              </p>
            )}
          </Surface>
          <Surface className="space-y-2">
            <h2 className="text-sm font-semibold">Plan versions</h2>
            {data.versions.map((v) => (
              <div key={v.id} className="flex justify-between border-b border-line py-2 text-xs last:border-0">
                <span>{v.planKey} v{v.version}</span>
                <span>{v.monthlyPriceUsd == null ? 'Custom' : `$${v.monthlyPriceUsd}`} · {v.active ? 'Active' : 'Superseded'}</span>
              </div>
            ))}
          </Surface>
          <Surface className="space-y-3 lg:col-span-2">
            <div>
              <h2 className="text-sm font-semibold">Create plan version</h2>
              <p className="text-xs text-ink-muted">Immutable versioning for prices, seats, discounts, trials and feature entitlements. Leave features empty to inherit the active version's entitlements.</p>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Field label="Plan">
                <Select value={versionForm.planKey} onChange={(e) => selectVersionPlan(e.target.value as PlanKey)}>
                  {PUBLIC_PLAN_KEYS.map((key) => <option key={key} value={key}>{BILLING_PLANS[key].name} ({key})</option>)}
                </Select>
              </Field>
              <Field label="Monthly price USD (blank = custom)">
                <Input value={versionForm.monthlyPriceUsd} onChange={(e) => setVersionForm({ ...versionForm, monthlyPriceUsd: e.target.value })} placeholder="1400" />
              </Field>
              <Field label="Annual discount %">
                <Input type="number" value={versionForm.annualDiscountPercent} onChange={(e) => setVersionForm({ ...versionForm, annualDiscountPercent: e.target.value })} />
              </Field>
              <Field label="Trial days">
                <Input type="number" value={versionForm.trialDays} onChange={(e) => setVersionForm({ ...versionForm, trialDays: e.target.value })} />
              </Field>
              <Field label="Included seats">
                <Input type="number" value={versionForm.includedSeats} onChange={(e) => setVersionForm({ ...versionForm, includedSeats: e.target.value })} />
              </Field>
              <Field label="Extra seat USD/month">
                <Input type="number" value={versionForm.extraSeatMonthlyUsd} onChange={(e) => setVersionForm({ ...versionForm, extraSeatMonthlyUsd: e.target.value })} />
              </Field>
              <Field label="Max extra seats">
                <Input type="number" value={versionForm.maxExtraSeats} onChange={(e) => setVersionForm({ ...versionForm, maxExtraSeats: e.target.value })} />
              </Field>
              <Field label="Reason">
                <Input value={versionForm.reason} onChange={(e) => setVersionForm({ ...versionForm, reason: e.target.value })} placeholder="Price refresh" />
              </Field>
              <Field label="Features JSON (optional)" className="sm:col-span-2 lg:col-span-4">
                <Input value={versionForm.featuresJson} onChange={(e) => setVersionForm({ ...versionForm, featuresJson: e.target.value })} placeholder='[{"featureKey":"ai_tasks","enabled":true,"limitValue":5000,"unit":"tasks/month"}]' />
              </Field>
            </div>
            <Button loading={savingVersion} onClick={() => void submitPlanVersion()}>Create plan version</Button>
          </Surface>
        </div>
      )}

      {section === 'subscriptions' && (
        <Surface className="space-y-2"><h2 className="text-sm font-semibold">Subscriptions</h2>{data.subscriptions.map((sub) => <div key={sub.id} className="grid gap-2 border-b border-line py-2 text-xs last:border-0 sm:grid-cols-5"><span>{sub.organizationId}</span><span>{sub.planName} · {sub.status}</span><span>${sub.monthlyPriceUsd}/mo</span><span>{sub.renewsAt ? new Date(sub.renewsAt).toLocaleDateString() : 'No renewal'}</span><StatusLine tone={sub.status === 'active' ? 'ok' : 'warn'} label={sub.status} /></div>)}</Surface>
      )}

      {section === 'invoices' && (
        <div className="space-y-4">
          <Surface className="space-y-2"><h2 className="text-sm font-semibold">Invoices</h2>{data.invoices.map((inv) => <div key={inv.id} className="flex flex-wrap justify-between gap-2 border-b border-line py-2 text-xs last:border-0"><span>{inv.invoiceNumber} · {inv.organizationId}</span><span>{formatCurrencyMinor(inv.amountMinor, inv.currency)} · {inv.status}</span></div>)}</Surface>
          <Surface className="space-y-2"><h2 className="text-sm font-semibold">Refunds and adjustments</h2>{data.adjustments.length === 0 ? <p className="text-xs text-ink-muted">No adjustments recorded.</p> : data.adjustments.map((a) => <div key={a.id} className="flex justify-between border-b border-line py-2 text-xs last:border-0"><span>{a.kind} · {a.organizationId}</span><span>{formatCurrencyMinor(a.amountMinor, a.currency)} · {a.status}</span></div>)}</Surface>
        </div>
      )}

      {section === 'credits' && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Surface className="space-y-2"><h2 className="text-sm font-semibold">Credit wallets</h2>{data.wallets.length === 0 ? <p className="text-xs text-ink-muted">No credit wallets yet.</p> : data.wallets.map((w) => <div key={w.organizationId} className="flex justify-between border-b border-line py-2 text-xs last:border-0"><span>{w.organizationId}</span><span>{w.purchasedBalance + w.promotionalBalance + w.grantedBalance}</span></div>)}</Surface>
          <Surface className="space-y-3"><h2 className="text-sm font-semibold">Grant credits</h2><Field label="Organization ID"><Input value={grant.organizationId} onChange={(e) => setGrant({ ...grant, organizationId: e.target.value })} /></Field><Field label="Category"><Select value={grant.category} onChange={(e) => setGrant({ ...grant, category: e.target.value })}><option value="granted">Granted</option><option value="promotional">Promotional</option><option value="purchased">Purchased</option></Select></Field><Field label="Amount"><Input type="number" value={grant.amount} onChange={(e) => setGrant({ ...grant, amount: e.target.value })} /></Field><Field label="Reason"><Input value={grant.reason} onChange={(e) => setGrant({ ...grant, reason: e.target.value })} /></Field><Field label="MFA step-up code"><Input inputMode="numeric" value={mfaCode} onChange={(e) => setMfaCode(e.target.value)} placeholder="6-digit code" /></Field><Button onClick={() => void submitGrant()}>Grant credits</Button><p className="text-xs text-ink-muted">Financial actions require platform-admin MFA step-up.</p></Surface>
        </div>
      )}

      {section === 'tax' && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Surface className="space-y-2"><h2 className="text-sm font-semibold">Tax configurations</h2>{data.taxConfigurations.length === 0 ? <p className="text-xs text-ink-muted">No tax configurations. Live checkout is blocked until one matches the billing country.</p> : data.taxConfigurations.map((t) => <div key={t.id} className="flex justify-between border-b border-line py-2 text-xs last:border-0"><span>{t.countryCode} {t.region || 'default'} · {t.taxName}</span><span>{t.ratePercent}%</span></div>)}</Surface>
          <Surface className="space-y-3"><h2 className="text-sm font-semibold">Save tax configuration</h2><div className="grid gap-3 sm:grid-cols-2"><Field label="Country code"><Input value={tax.countryCode} onChange={(e) => setTax({ ...tax, countryCode: e.target.value.toUpperCase() })} /></Field><Field label="Region"><Input value={tax.region} onChange={(e) => setTax({ ...tax, region: e.target.value })} /></Field><Field label="Tax name"><Input value={tax.taxName} onChange={(e) => setTax({ ...tax, taxName: e.target.value })} /></Field><Field label="Rate %"><Input type="number" value={tax.ratePercent} onChange={(e) => setTax({ ...tax, ratePercent: e.target.value })} /></Field></div><Button onClick={() => void submitTax()}>Save tax configuration</Button></Surface>
          <Surface className="space-y-3 lg:col-span-2"><h2 className="text-sm font-semibold">Coupons</h2><div className="grid gap-3 sm:grid-cols-4"><Field label="Code"><Input value={coupon.code} onChange={(e) => setCoupon({ ...coupon, code: e.target.value })} /></Field><Field label="Description"><Input value={coupon.description} onChange={(e) => setCoupon({ ...coupon, description: e.target.value })} /></Field><Field label="Discount %"><Input type="number" value={coupon.discountPercent} onChange={(e) => setCoupon({ ...coupon, discountPercent: e.target.value })} /></Field><Field label="Max redemptions"><Input type="number" value={coupon.maxRedemptions} onChange={(e) => setCoupon({ ...coupon, maxRedemptions: e.target.value })} /></Field></div><Button onClick={() => void submitCoupon()}>Create coupon</Button><div className="space-y-1">{data.coupons.map((c) => <div key={c.id} className="flex justify-between text-xs"><span>{c.code} · {c.discountPercent}%</span><span>{c.redemptionCount} redeemed</span></div>)}</div></Surface>
        </div>
      )}

      {section === 'enterprise' && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Surface className="space-y-2">
            <h2 className="text-sm font-semibold">Enterprise contracts</h2>
            {data.enterpriseContracts.length === 0 ? <p className="text-xs text-ink-muted">No enterprise contracts.</p> : data.enterpriseContracts.map((c) => (
              <div key={c.id} className="flex flex-wrap justify-between gap-2 border-b border-line py-2 text-xs last:border-0">
                <span>{c.contractNumber} · {c.organizationId}</span>
                <span>{c.status} · {c.customPriceMinor / 100} {c.currency} · {c.billingCycle}</span>
              </div>
            ))}
          </Surface>
          <Surface className="space-y-3">
            <h2 className="text-sm font-semibold">Create enterprise contract</h2>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Organization ID"><Input value={contract.organizationId} onChange={(e) => setContract({ ...contract, organizationId: e.target.value })} /></Field>
              <Field label="Purchase order ref"><Input value={contract.purchaseOrderRef} onChange={(e) => setContract({ ...contract, purchaseOrderRef: e.target.value })} /></Field>
              <Field label="Starts at"><Input type="datetime-local" value={contract.startAt} onChange={(e) => setContract({ ...contract, startAt: e.target.value })} /></Field>
              <Field label="Ends at"><Input type="datetime-local" value={contract.endAt} onChange={(e) => setContract({ ...contract, endAt: e.target.value })} /></Field>
              <Field label="Billing cycle"><Select value={contract.billingCycle} onChange={(e) => setContract({ ...contract, billingCycle: e.target.value })}><option value="annual">Annual</option><option value="monthly">Monthly</option></Select></Field>
              <Field label="Currency"><Input value={contract.currency} onChange={(e) => setContract({ ...contract, currency: e.target.value.toUpperCase() })} /></Field>
              <Field label="Custom price (minor units)"><Input type="number" value={contract.customPriceMinor} onChange={(e) => setContract({ ...contract, customPriceMinor: e.target.value })} /></Field>
              <Field label="Payment terms (days)"><Input type="number" value={contract.paymentTermsDays} onChange={(e) => setContract({ ...contract, paymentTermsDays: e.target.value })} /></Field>
            </div>
            <Field label="Entitlement overrides (JSON array)"><Input value={contract.featuresJson} onChange={(e) => setContract({ ...contract, featuresJson: e.target.value })} placeholder='[{"featureKey":"ai_tasks","limitValue":5000}]' /></Field>
            <label className="flex items-center gap-2 text-xs text-ink-muted"><input type="checkbox" checked={contract.activate} onChange={(e) => setContract({ ...contract, activate: e.target.checked })} /> Activate immediately (writes contract entitlements and enterprise subscription)</label>
            <Button onClick={() => void submitContract()}>Create contract</Button>
          </Surface>
        </div>
      )}

      {section === 'partners' && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Surface className="space-y-2">
            <h2 className="text-sm font-semibold">Partners</h2>
            {data.partners.length === 0 ? <p className="text-xs text-ink-muted">No partners yet.</p> : data.partners.map((p) => (
              <div key={p.id} className="flex flex-wrap justify-between gap-2 border-b border-line py-2 text-xs last:border-0">
                <span>{p.name} · {p.type}</span>
                <span>{p.commissionPercent}% · {p.status}</span>
              </div>
            ))}
            <h3 className="pt-2 text-xs font-semibold text-ink">Commission accruals</h3>
            {data.partnerCommissions.length === 0 ? <p className="text-xs text-ink-muted">No commissions accrued.</p> : data.partnerCommissions.map((c) => (
              <div key={c.id} className="flex justify-between border-b border-line py-2 text-xs last:border-0"><span>{c.partnerId} · {c.organizationId || '—'}</span><span>{formatCurrencyMinor(c.amountMinor, c.currency)} · {c.status}</span></div>
            ))}
            <h3 className="pt-2 text-xs font-semibold text-ink">Payouts</h3>
            {data.partnerPayouts.length === 0 ? <p className="text-xs text-ink-muted">No partner payouts.</p> : data.partnerPayouts.map((p) => (
              <div key={p.id} className="flex justify-between border-b border-line py-2 text-xs last:border-0"><span>{p.partnerId} · {p.reference}</span><span>{formatCurrencyMinor(p.amountMinor, p.currency)} · {p.status}</span></div>
            ))}
          </Surface>
          <Surface className="space-y-3">
            <h2 className="text-sm font-semibold">Create partner</h2>
            <Field label="Partner name"><Input value={partner.name} onChange={(e) => setPartner({ ...partner, name: e.target.value })} /></Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Type"><Select value={partner.type} onChange={(e) => setPartner({ ...partner, type: e.target.value })}><option value="referral">Referral</option><option value="reseller">Reseller</option><option value="integration">Integration</option></Select></Field>
              <Field label="Commission %"><Input type="number" value={partner.commissionPercent} onChange={(e) => setPartner({ ...partner, commissionPercent: e.target.value })} /></Field>
            </div>
            <Field label="Payout terms"><Input value={partner.payoutTerms} onChange={(e) => setPartner({ ...partner, payoutTerms: e.target.value })} /></Field>
            <Button onClick={() => void submitPartner()}>Create partner</Button>
          </Surface>
        </div>
      )}

      {section === 'marketplace' && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Surface className="space-y-2">
            <h2 className="text-sm font-semibold">Marketplace listings</h2>
            {data.marketplaceListings.length === 0 ? <p className="text-xs text-ink-muted">No marketplace listings.</p> : data.marketplaceListings.map((l) => (
              <div key={l.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-line py-2 text-xs last:border-0">
                <span>{l.name} · {l.providerKey} · {formatCurrencyMinor(l.priceMinor, l.currency)}</span>
                <span className="flex items-center gap-2">{l.status}{l.status !== 'approved' && <Button size="sm" variant="secondary" onClick={() => void approveListing(l.id)}>Approve</Button>}</span>
              </div>
            ))}
            <h3 className="pt-2 text-xs font-semibold text-ink">Purchases</h3>
            {data.marketplacePurchases.length === 0 ? <p className="text-xs text-ink-muted">No marketplace purchases.</p> : data.marketplacePurchases.map((p) => (
              <div key={p.id} className="flex justify-between border-b border-line py-2 text-xs last:border-0"><span>{p.organizationId} · {p.listingId}</span><span>{p.status}</span></div>
            ))}
          </Surface>
          <Surface className="space-y-3">
            <h2 className="text-sm font-semibold">Create marketplace listing</h2>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Provider key"><Input value={listing.providerKey} onChange={(e) => setListing({ ...listing, providerKey: e.target.value })} /></Field>
              <Field label="Name"><Input value={listing.name} onChange={(e) => setListing({ ...listing, name: e.target.value })} /></Field>
              <Field label="Pricing model"><Select value={listing.pricingModel} onChange={(e) => setListing({ ...listing, pricingModel: e.target.value })}><option value="one_time">One-time</option><option value="monthly">Monthly</option></Select></Field>
              <Field label="Price (minor units)"><Input type="number" value={listing.priceMinor} onChange={(e) => setListing({ ...listing, priceMinor: e.target.value })} /></Field>
              <Field label="Currency"><Input value={listing.currency} onChange={(e) => setListing({ ...listing, currency: e.target.value.toUpperCase() })} /></Field>
              <Field label="Status"><Select value={listing.status} onChange={(e) => setListing({ ...listing, status: e.target.value })}><option value="pending">Pending approval</option><option value="approved">Approved</option></Select></Field>
            </div>
            <Field label="Description"><Input value={listing.description} onChange={(e) => setListing({ ...listing, description: e.target.value })} /></Field>
            <Button onClick={() => void submitListing()}>Create listing</Button>
          </Surface>
        </div>
      )}

      {section === 'operations' && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Surface className="space-y-2"><h2 className="text-sm font-semibold">Dunning attempts</h2>{data.dunning.length === 0 ? <p className="text-xs text-ink-muted">No dunning attempts.</p> : data.dunning.map((d) => <div key={d.id} className="flex justify-between border-b border-line py-2 text-xs last:border-0"><span>{d.organizationId} · attempt {d.attemptNo}</span><span>{d.status} · {new Date(d.scheduledAt).toLocaleDateString()}</span></div>)}</Surface>
          <Surface className="space-y-2"><h2 className="text-sm font-semibold">Webhook events</h2>{data.webhooks.map((w) => <div key={w.id} className="flex justify-between border-b border-line py-2 text-xs last:border-0"><span>{w.providerKey} · {w.eventType}</span><span>{w.status}</span></div>)}</Surface>
        </div>
      )}

      {section === 'ledger' && (
        <Surface className="space-y-2"><h2 className="text-sm font-semibold">Financial ledger entries</h2>{data.ledger.length === 0 ? <p className="text-xs text-ink-muted">No posted ledger entries.</p> : data.ledger.map((entry) => <div key={entry.id} className="grid gap-2 border-b border-line py-2 text-xs last:border-0 sm:grid-cols-5"><span>{entry.organizationId}</span><span>{entry.account}</span><span>Dr {entry.debitMinor}</span><span>Cr {entry.creditMinor}</span><span>{entry.currency}</span></div>)}</Surface>
      )}
    </div>
  );
}
