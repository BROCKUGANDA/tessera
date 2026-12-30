import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, CheckCircle2, CreditCard, Download, FileText } from 'lucide-react';
import { apiFetch, apiJson } from '../../lib/firebase';
import { formatCurrencyMinor, type BillingPlanDef } from '../../domain/billingAndTools';
import { formatUsageLimit, usageBarPercent } from '../../domain/entitlements';
import { Alert, Button, Field, Input, PageHeader, Skeleton, StatusLine, Surface, useToast } from '../../components/ui';

interface BillingOverview {
  paystackConfigured: boolean;
  paystackMode: string;
  isSandbox: boolean;
  subscription: {
    planKey: string;
    planName: string;
    billingCycle: string;
    seatLimit: number;
    seatsUsed: number;
    monthlyPriceUsd: number;
    status: string;
    renewsAt: string | null;
    cancelAtPeriodEnd: boolean;
    extraSeats?: number;
    addons?: string[];
  } | null;
  usage: Array<{ metricKey: string; label: string; unit: string; quantity: number; limitValue: number; overLimit: boolean }>;
  billingProfile: {
    legalName: string;
    billingEmail: string;
    addressLine: string;
    city: string;
    country: string;
    taxId: string;
    preferredCurrency: string;
    lastCardBrand?: string | null;
    lastCardLast4?: string | null;
  } | null;
  invoices: Array<{ id: string; invoiceNumber: string; amountMinor: number; currency: string; status: string; issuedAt: string; planName: string }>;
  plans: Array<BillingPlanDef & { annualDiscountPercent: number }>;
}

interface CreditsData {
  wallet: { purchasedBalance: number; promotionalBalance: number; grantedBalance: number; totalBalance: number; currency: string };
  transactions: Array<{ id: string; kind: string; category: string; amount: number; balanceAfter: number; reason: string; createdAt: string }>;
  packages: Array<{ id: string; name: string; credits: number; priceMinor: number; currency: string; expiresInDays: number | null }>;
}

const SECTIONS = [
  { key: 'overview', label: 'Overview' },
  { key: 'plan', label: 'Plan' },
  { key: 'usage', label: 'Usage' },
  { key: 'credits', label: 'Credits' },
  { key: 'invoices', label: 'Invoices' },
  { key: 'profile', label: 'Billing profile' },
  { key: 'cancel', label: 'Cancellation' },
];

export function BillingSettingsPage() {
  const params = useParams<{ section?: string }>();
  const section = SECTIONS.some((s) => s.key === params.section) ? params.section! : 'overview';
  const { pushToast } = useToast();
  const [overview, setOverview] = useState<BillingOverview | null>(null);
  const [credits, setCredits] = useState<CreditsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [savingProfile, setSavingProfile] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [profile, setProfile] = useState({ legalName: '', billingEmail: '', addressLine: '', city: '', country: 'Nigeria', taxId: '', preferredCurrency: 'USD' });

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [ov, cr] = await Promise.all([
        apiJson<BillingOverview>('/api/v1/billing/overview'),
        apiJson<CreditsData>('/api/v1/billing/credits'),
      ]);
      setOverview(ov);
      setCredits(cr);
      if (ov.billingProfile) {
        setProfile({
          legalName: ov.billingProfile.legalName,
          billingEmail: ov.billingProfile.billingEmail,
          addressLine: ov.billingProfile.addressLine,
          city: ov.billingProfile.city,
          country: ov.billingProfile.country,
          taxId: ov.billingProfile.taxId,
          preferredCurrency: ov.billingProfile.preferredCurrency,
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load billing.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const saveProfile = async () => {
    setSavingProfile(true);
    try {
      await apiJson('/api/v1/billing/profile', { method: 'PUT', body: JSON.stringify(profile) });
      pushToast('Billing profile saved.', 'ok');
      await load();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to save billing profile.', 'danger');
    } finally {
      setSavingProfile(false);
    }
  };

  const cancelSubscription = async () => {
    setCancelling(true);
    try {
      await apiJson('/api/v1/billing/subscription/cancel', { method: 'POST', body: JSON.stringify({ reason: cancelReason || 'Requested by workspace admin' }) });
      pushToast('Cancellation scheduled for the end of the current period.', 'ok');
      await load();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to schedule cancellation.', 'danger');
    } finally {
      setCancelling(false);
    }
  };

  const resumeSubscription = async () => {
    try {
      await apiJson('/api/v1/billing/subscription/resume', { method: 'POST' });
      pushToast('Subscription renewal resumed.', 'ok');
      await load();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to resume subscription.', 'danger');
    }
  };

  const buyCredits = async (packageId: string) => {
    try {
      const result = await apiJson<{ mode: string; reference: string; authorizationUrl?: string }>(`/api/v1/billing/credits/packages/${packageId}/checkout`, { method: 'POST' });
      if (result.authorizationUrl) {
        window.location.href = result.authorizationUrl;
      } else {
        pushToast(`Sandbox credit purchase initialized (${result.reference}).`, 'info');
      }
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to start credit purchase.', 'danger');
    }
  };

  const downloadInvoice = async (invoiceId: string) => {
    try {
      const response = await apiFetch(`/api/v1/billing/invoices/${invoiceId}/pdf`);
      if (!response.ok) throw new Error('Invoice PDF could not be generated.');
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `invoice-${invoiceId}.pdf`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to download invoice.', 'danger');
    }
  };

  if (loading) {
    return <div className="space-y-4"><Skeleton className="h-24 w-full" /><Skeleton className="h-72 w-full" /></div>;
  }
  if (error || !overview) {
    return <Alert tone="danger" title="Billing unavailable">{error || 'Unable to load billing.'}</Alert>;
  }

  const sub = overview.subscription;
  const plan = overview.plans.find((p) => p.key === sub?.planKey);

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Settings"
        title="Billing & Subscription"
        description="Plan, usage, credits, invoices and payment details for this workspace."
        actions={<Link to="/org/overview"><Button variant="secondary" size="sm"><ArrowLeft className="h-3.5 w-3.5" /> Back to workspace</Button></Link>}
      />
      <nav aria-label="Billing sections" className="flex flex-wrap gap-2">
        {SECTIONS.map((item) => (
          <Link key={item.key} to={`/org/billing/${item.key}`}>
            <Button size="sm" variant={section === item.key ? 'primary' : 'secondary'}>{item.label}</Button>
          </Link>
        ))}
      </nav>

      {section === 'overview' && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Surface className="space-y-3">
            <p className="text-xs uppercase tracking-wider text-ink-muted">Current subscription</p>
            <h2 className="font-display text-2xl text-ink">{sub ? `${sub.planName} · ${sub.billingCycle}` : 'No subscription'}</h2>
            {sub ? (
              <>
                <StatusLine tone={sub.status === 'active' ? 'ok' : 'warn'} label={sub.cancelAtPeriodEnd ? 'Cancels at period end' : sub.status} />
                <p className="text-sm text-ink-muted">Next renewal: {sub.renewsAt ? new Date(sub.renewsAt).toLocaleDateString() : 'No renewal date'}</p>
                <p className="text-sm text-ink-muted">Seats: {sub.seatsUsed}/{sub.seatLimit} used</p>
                <p className="text-sm text-ink-muted">Monthly price: ${sub.monthlyPriceUsd}</p>
              </>
            ) : <p className="text-sm text-ink-muted">Choose a plan to activate intelligence workflows.</p>}
            <div className="flex gap-2 pt-2"><Link to="/org/billing/plan"><Button size="sm">Compare plans</Button></Link><Link to="/org/checkout"><Button size="sm" variant="secondary">Checkout</Button></Link></div>
          </Surface>
          <Surface className="space-y-3">
            <p className="text-xs uppercase tracking-wider text-ink-muted">Credits</p>
            <p className="font-mono text-3xl text-ink">{credits?.wallet.totalBalance.toLocaleString() ?? 0}</p>
            <p className="text-xs text-ink-muted">Purchased {credits?.wallet.purchasedBalance ?? 0} · Promotional {credits?.wallet.promotionalBalance ?? 0} · Granted {credits?.wallet.grantedBalance ?? 0}</p>
            <Link to="/org/billing/credits"><Button size="sm" variant="secondary">Open credit wallet</Button></Link>
          </Surface>
          <Surface className="space-y-3 lg:col-span-2">
            <p className="text-xs uppercase tracking-wider text-ink-muted">Usage this period</p>
            <div className="grid gap-3 sm:grid-cols-2">
              {overview.usage.map((u) => {
                const pct = usageBarPercent(u.quantity, u.limitValue);
                return (
                  <div key={u.metricKey} className="space-y-1">
                    <div className="flex justify-between text-xs"><span className="text-ink">{u.label}</span><span className="font-mono text-ink-muted">{u.quantity} / {Number.isFinite(u.limitValue) ? formatUsageLimit(u.limitValue) : 'Unlimited'}</span></div>
                    <div className="h-2 rounded bg-surface-muted"><div className="h-2 rounded bg-accent" style={{ width: `${pct}%` }} /></div>
                  </div>
                );
              })}
            </div>
          </Surface>
        </div>
      )}

      {section === 'plan' && (
        <div className="grid gap-4 md:grid-cols-2">
          {overview.plans.filter((p) => p.monthlyUsd != null && p.monthlyUsd > 0).map((p) => (
            <Surface key={p.key} className="flex flex-col justify-between gap-4">
              <div><h3 className="font-display text-xl text-ink">{p.name}</h3><p className="text-xs text-ink-muted">{p.tagline}</p><p className="mt-2 font-mono text-lg text-ink">${p.monthlyUsd}/mo</p><p className="text-xs text-ink-muted">{p.includedSeats} included seats · {p.annualDiscountPercent}% annual discount</p></div>
              <div className="flex gap-2"><Link to={`/checkout?plan=${p.key}&cycle=${sub?.billingCycle || 'annual'}`}><Button size="sm">Choose {p.name}</Button></Link>{plan?.key === p.key && <StatusLine tone="ok" label="Current plan" />}</div>
            </Surface>
          ))}
        </div>
      )}

      {section === 'usage' && (
        <Surface className="space-y-4">
          <h2 className="text-sm font-semibold text-ink">Usage and allowances</h2>
          {overview.usage.map((u) => (
            <div key={u.metricKey} className="space-y-1 border-b border-line pb-3 last:border-0">
              <div className="flex justify-between text-sm"><span>{u.label}</span><span className="font-mono">{u.quantity} / {Number.isFinite(u.limitValue) ? formatUsageLimit(u.limitValue) : 'Unlimited'} {u.unit}</span></div>
              <div className="h-2 rounded bg-surface-muted"><div className="h-2 rounded bg-accent" style={{ width: `${usageBarPercent(u.quantity, u.limitValue)}%` }} /></div>
              {u.overLimit && <p className="text-xs text-warn">Allowance exhausted. Upgrade or purchase credits to continue.</p>}
            </div>
          ))}
        </Surface>
      )}

      {section === 'credits' && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Surface className="space-y-3"><h2 className="text-sm font-semibold text-ink">Credit wallet</h2><p className="font-mono text-3xl">{credits?.wallet.totalBalance.toLocaleString() ?? 0}</p><p className="text-xs text-ink-muted">Purchased {credits?.wallet.purchasedBalance ?? 0} · Promotional {credits?.wallet.promotionalBalance ?? 0} · Granted {credits?.wallet.grantedBalance ?? 0}</p></Surface>
          <Surface className="space-y-3"><h2 className="text-sm font-semibold text-ink">Credit packages</h2>{credits?.packages.length ? credits.packages.map((pkg) => (<div key={pkg.id} className="flex items-center justify-between gap-3 border-b border-line pb-2 last:border-0"><div><p className="text-sm text-ink">{pkg.name}</p><p className="text-xs text-ink-muted">{pkg.credits.toLocaleString()} credits · {formatCurrencyMinor(pkg.priceMinor, pkg.currency)}</p></div><Button size="sm" onClick={() => void buyCredits(pkg.id)}><CreditCard className="h-3.5 w-3.5" /> Buy</Button></div>)) : <p className="text-xs text-ink-muted">No credit packages are configured.</p>}</Surface>
          <Surface className="space-y-2 lg:col-span-2"><h2 className="text-sm font-semibold text-ink">Credit history</h2>{(credits?.transactions ?? []).length === 0 ? <p className="text-xs text-ink-muted">No credit transactions yet.</p> : credits!.transactions.map((tx) => <div key={tx.id} className="flex justify-between gap-3 border-b border-line py-2 text-xs last:border-0"><span>{tx.reason || tx.kind}</span><span className={tx.amount < 0 ? 'text-warn' : 'text-ok'}>{tx.amount > 0 ? '+' : ''}{tx.amount}</span></div>)}</Surface>
        </div>
      )}

      {section === 'invoices' && (
        <Surface className="space-y-3">
          <h2 className="text-sm font-semibold text-ink">Invoices</h2>
          {overview.invoices.length === 0 ? <p className="text-xs text-ink-muted">No invoices yet.</p> : overview.invoices.map((inv) => (
            <div key={inv.id} className="flex flex-wrap items-center justify-between gap-3 border-b border-line py-3 last:border-0">
              <div><p className="text-sm text-ink">{inv.invoiceNumber} · {inv.planName}</p><p className="text-xs text-ink-muted">{new Date(inv.issuedAt).toLocaleDateString()} · {formatCurrencyMinor(inv.amountMinor, inv.currency)}</p></div>
              <div className="flex items-center gap-2"><StatusLine tone={inv.status === 'paid' ? 'ok' : 'warn'} label={inv.status} /><Button size="sm" variant="secondary" onClick={() => void downloadInvoice(inv.id)}><Download className="h-3.5 w-3.5" /> PDF</Button></div>
            </div>
          ))}
        </Surface>
      )}

      {section === 'profile' && (
        <Surface className="space-y-4">
          <h2 className="text-sm font-semibold text-ink">Billing profile and tax details</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Legal name"><Input value={profile.legalName} onChange={(e) => setProfile({ ...profile, legalName: e.target.value })} /></Field>
            <Field label="Billing email"><Input type="email" value={profile.billingEmail} onChange={(e) => setProfile({ ...profile, billingEmail: e.target.value })} /></Field>
            <Field label="Address"><Input value={profile.addressLine} onChange={(e) => setProfile({ ...profile, addressLine: e.target.value })} /></Field>
            <Field label="City"><Input value={profile.city} onChange={(e) => setProfile({ ...profile, city: e.target.value })} /></Field>
            <Field label="Country"><Input value={profile.country} onChange={(e) => setProfile({ ...profile, country: e.target.value })} /></Field>
            <Field label="Tax ID"><Input value={profile.taxId} onChange={(e) => setProfile({ ...profile, taxId: e.target.value })} /></Field>
          </div>
          <Button onClick={() => void saveProfile()} loading={savingProfile}>Save billing profile</Button>
          <p className="text-xs text-ink-muted">Payment method: {overview.billingProfile?.lastCardBrand ? `${overview.billingProfile.lastCardBrand} ending ${overview.billingProfile.lastCardLast4}` : 'not on file'}.</p>
        </Surface>
      )}

      {section === 'cancel' && (
        <Surface className="space-y-4">
          <h2 className="text-sm font-semibold text-ink">Subscription cancellation</h2>
          {sub?.cancelAtPeriodEnd ? (
            <><Alert tone="warn" title="Cancellation scheduled">Your workspace keeps paid access until {sub.renewsAt ? new Date(sub.renewsAt).toLocaleDateString() : 'the end of the period'}.</Alert><Button onClick={() => void resumeSubscription()}>Resume renewal</Button></>
          ) : (
            <><p className="text-sm text-ink-muted">You can downgrade, pause, or contact support instead. Cancellation stops future renewals and keeps your data.</p><Field label="Reason"><Input value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} placeholder="Consolidating teams, seasonal pause, etc." /></Field><Button variant="secondary" loading={cancelling} onClick={() => void cancelSubscription()}>Schedule cancellation</Button></>
          )}
        </Surface>
      )}
    </div>
  );
}
