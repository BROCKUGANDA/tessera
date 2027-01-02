import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Check } from 'lucide-react';
import { TesseraMark } from '../../components/brand/TesseraMark';
import { Alert, Button, Field, Input, Select, Surface } from '../../components/ui';
import { useAuth } from '../../lib/auth';
import { apiJson } from '../../lib/firebase';
import { parseCsvList } from '../../lib/format';
import { AUTONOMY_LEVEL_INFO, type AutonomyLevel } from '../../domain/policyEngine';
import { dashboardPathForRole, roleLabel } from '../../lib/dashboard';

const STEPS = ['Profile', 'First intention', 'Agent autonomy', 'Integrations', 'Confirm'];

export function OnboardingPage() {
  const { me, refreshMe } = useAuth();
  const navigate = useNavigate();
  const [step, setStep] = useState(0);
  const [fullName, setFullName] = useState(me?.profile?.fullName || me?.actor.displayName || '');
  const [title, setTitle] = useState(me?.profile?.title || '');
  const [org, setOrg] = useState(me?.profile?.currentOrganization || '');
  const [industries, setIndustries] = useState('Climate Tech, Enterprise AI');
  const [regions, setRegions] = useState('Europe, North America');
  const [intentTitle, setIntentTitle] = useState('');
  const [intentCategory, setIntentCategory] = useState('founder');
  const [intentOutcome, setIntentOutcome] = useState('Mutually approved 30-minute introductory call');
  const [autonomy, setAutonomy] = useState<AutonomyLevel>(1);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleFinish = async () => {
    setSaving(true);
    setError(null);
    try {
      await apiJson('/api/v1/me/onboarding', {
        method: 'POST',
        body: JSON.stringify({
          fullName: fullName.trim() || undefined,
          title: title.trim() || undefined,
          currentOrganization: org.trim() || undefined,
          industries: parseCsvList(industries),
          regions: parseCsvList(regions),
          autonomyLevel: autonomy,
          firstIntentTitle: intentTitle.trim() || undefined,
          firstIntentCategory: intentCategory,
          firstIntentOutcome: intentOutcome.trim() || undefined,
        }),
      });
      const updated = await refreshMe();
      navigate(dashboardPathForRole(updated?.actor.role ?? me?.actor.role, updated?.actor.platformRole ?? me?.actor.platformRole), { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save onboarding settings.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="min-h-screen bg-canvas text-ink">
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex h-16 max-w-3xl items-center justify-between px-6">
          <TesseraMark tone="dark" size="sm" />
          <span className="font-mono text-xs text-ink-muted">
            Step {step + 1} of {STEPS.length} · {STEPS[step]}
          </span>
        </div>
      </header>

      <main className="mx-auto max-w-3xl px-6 py-12">
        <div className="mb-8 grid grid-cols-5 gap-2">
          {STEPS.map((label, i) => (
            <div key={label} className="space-y-1.5">
              <div className={`h-1 rounded-[1px] ${i <= step ? 'bg-accent' : 'bg-line'}`} />
              <p className={`hidden text-[11px] sm:block ${i === step ? 'font-medium text-ink' : 'text-ink-muted'}`}>
                {label}
              </p>
            </div>
          ))}
        </div>

        <Surface padding="lg" className="space-y-6">
          {error && <Alert tone="danger">{error}</Alert>}

          {step === 0 && (
            <>
              <div className="space-y-1">
                <h1 className="font-display text-2xl text-ink">Establish your profile</h1>
                <p className="text-sm text-ink-muted">
                  Only fields you mark as visible leave your private boundary. You can adjust per-field visibility across five tiers at any time.
                </p>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Full name" required>
                  <Input value={fullName} onChange={(e) => setFullName(e.target.value)} />
                </Field>
                <Field label="Title / role">
                  <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Managing Partner" />
                </Field>
              </div>
              <Field label="Current organization">
                <Input value={org} onChange={(e) => setOrg(e.target.value)} placeholder="Organization name" />
              </Field>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Focus industries (comma-separated)">
                  <Input value={industries} onChange={(e) => setIndustries(e.target.value)} />
                </Field>
                <Field label="Primary regions (comma-separated)">
                  <Input value={regions} onChange={(e) => setRegions(e.target.value)} />
                </Field>
              </div>
            </>
          )}

          {step === 1 && (
            <>
              <div className="space-y-1">
                <h1 className="font-display text-2xl text-ink">Define a first intention (optional)</h1>
                <p className="text-sm text-ink-muted">
                  Tell your personal agent one relationship worth discovering. You can skip this and add detailed intentions later.
                </p>
              </div>
              <Field label="Who would you like to meet?">
                <Input
                  value={intentTitle}
                  onChange={(e) => setIntentTitle(e.target.value)}
                  placeholder="e.g., European Series A grid-storage founders"
                />
              </Field>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Category">
                  <Select value={intentCategory} onChange={(e) => setIntentCategory(e.target.value)}>
                    <option value="founder">Founder</option>
                    <option value="investor">Investor</option>
                    <option value="partner">Partner</option>
                    <option value="advisor">Advisor</option>
                    <option value="hire">Executive hire</option>
                    <option value="researcher">Researcher</option>
                  </Select>
                </Field>
                <Field label="Desired outcome">
                  <Input value={intentOutcome} onChange={(e) => setIntentOutcome(e.target.value)} />
                </Field>
              </div>
            </>
          )}

          {step === 2 && (
            <>
              <div className="space-y-1">
                <h1 className="font-display text-2xl text-ink">Set your agent autonomy ceiling</h1>
                <p className="text-sm text-ink-muted">
                  Tessera strictly caps autonomy at Level 3. No agent can ever approve an introduction or reveal your identity.
                </p>
              </div>
              <div className="space-y-3">
                {([0, 1, 2, 3] as AutonomyLevel[]).map((lvl) => {
                  const info = AUTONOMY_LEVEL_INFO[lvl];
                  const active = autonomy === lvl;
                  return (
                    <button
                      key={lvl}
                      type="button"
                      onClick={() => setAutonomy(lvl)}
                      className={`flex w-full items-start justify-between gap-4 rounded-[5px] border p-4 text-left transition-colors cursor-pointer ${
                        active ? 'border-accent bg-warm-soft/60' : 'border-line hover:bg-surface-muted/60'
                      }`}
                    >
                      <div className="space-y-1">
                        <p className="text-sm font-semibold text-ink">
                          Level {lvl} · {info.name}
                        </p>
                        <p className="text-xs leading-relaxed text-ink-muted">{info.summary}</p>
                      </div>
                      {active && <Check className="mt-0.5 h-4 w-4 shrink-0 text-accent" />}
                    </button>
                  );
                })}
              </div>
            </>
          )}

          {step === 3 && (
            <>
              <div className="space-y-1">
                <h1 className="font-display text-2xl text-ink">External integrations are optional</h1>
                <p className="text-sm text-ink-muted">
                  Tessera never requires access to your email inbox or calendar to start. You can
                  configure metadata-first adapters later from the Integrations Hub when your
                  organization supplies credentials.
                </p>
              </div>
              <div className="divide-y divide-line border-y border-line text-sm">
                {[
                  ['Workspace graph & manual records', 'Active by default'],
                  ['Google Workspace / Microsoft 365', 'Skipped · Optional'],
                  ['CRM (Salesforce / HubSpot / Affinity)', 'Skipped · Optional'],
                ].map(([name, status]) => (
                  <div key={name} className="flex items-center justify-between py-3.5">
                    <span className="text-ink">{name}</span>
                    <span className="text-xs text-ink-muted">{status}</span>
                  </div>
                ))}
              </div>
            </>
          )}

          {step === 4 && (
            <>
              <div className="space-y-1">
                <h1 className="font-display text-2xl text-ink">Review permissions & activate</h1>
                <p className="text-sm text-ink-muted">
                  Confirm your baseline workspace settings. Everything can be adjusted or revoked in the Privacy Center.
                </p>
              </div>
              <dl className="divide-y divide-line border-y border-line text-sm">
                <div className="flex justify-between py-3">
                  <dt className="text-ink-muted">Profile</dt>
                  <dd className="font-medium text-ink">{fullName || 'Unset'} {org ? `· ${org}` : ''}</dd>
                </div>
                <div className="flex justify-between py-3">
                  <dt className="text-ink-muted">Role</dt>
                  <dd className="font-medium text-ink">
                    {me?.actor.role ? roleLabel(me.actor.role) : 'Unset'} ({String(me?.actor.role ?? '')})
                  </dd>
                </div>
                <div className="flex justify-between py-3">
                  <dt className="text-ink-muted">Workspace</dt>
                  <dd className="font-medium text-ink">{me?.organization?.name ?? me?.actor.organizationId ?? 'Unset'}</dd>
                </div>
                <div className="flex justify-between py-3">
                  <dt className="text-ink-muted">First intention</dt>
                  <dd className="font-medium text-ink">{intentTitle.trim() || 'None yet (add anytime)'}</dd>
                </div>
                <div className="flex justify-between py-3">
                  <dt className="text-ink-muted">Agent autonomy</dt>
                  <dd className="font-medium text-ink">Level {autonomy} · {AUTONOMY_LEVEL_INFO[autonomy].name}</dd>
                </div>
                <div className="flex justify-between py-3">
                  <dt className="text-ink-muted">Identity disclosure</dt>
                  <dd className="font-medium text-tone-ok">Human-only · Blind by default</dd>
                </div>
                <div className="flex justify-between py-3">
                  <dt className="text-ink-muted">Email access</dt>
                  <dd className="font-medium text-ink">Not connected</dd>
                </div>
              </dl>
              {me?.actor.role === 'external_participant' && (
                <p className="mt-3 text-sm text-ink-muted">
                  Guest access is limited to your introduction proposals and privacy settings.
                </p>
              )}
            </>
          )}

          <div className="flex items-center justify-between border-t border-line pt-5">
            <Button
              variant="ghost"
              disabled={step === 0}
              onClick={() => setStep((s) => Math.max(0, s - 1))}
            >
              <ArrowLeft className="h-4 w-4" />
              <span>Back</span>
            </Button>

            {step < STEPS.length - 1 ? (
              <Button variant="primary" onClick={() => setStep((s) => Math.min(STEPS.length - 1, s + 1))}>
                <span>{step === 1 || step === 3 ? 'Continue / Skip' : 'Continue'}</span>
                <ArrowRight className="h-4 w-4" />
              </Button>
            ) : (
              <Button variant="primary" loading={saving} onClick={handleFinish}>
                <span>Activate workspace</span>
                <Check className="h-4 w-4" />
              </Button>
            )}
          </div>
        </Surface>
      </main>
    </div>
  );
}
