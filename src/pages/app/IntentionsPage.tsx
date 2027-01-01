import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { Pause, Play, Plus, Sparkles, Trash2 } from 'lucide-react';
import { apiJson } from '../../lib/firebase';
import type { IntentRecord, OfferRecord } from '../../lib/types';
import { formatCategory, formatDate, parseCsvList } from '../../lib/format';
import { validateIntentDraft } from '../../domain/intentValidator';
import {
  Alert,
  Button,
  Dialog,
  EmptyState,
  Field,
  Input,
  MetaLine,
  PageHeader,
  Select,
  Skeleton,
  StatusLine,
  Surface,
  Tabs,
  Textarea,
  useToast,
} from '../../components/ui';
import { IntentConstellation } from '../../components/signature';

interface ExtractedIntent {
  title: string;
  description: string;
  category: string;
  desiredRelationship: string;
  industries: string[];
  geographies: string[];
  orgSize?: string;
  seniority?: string;
  expertise?: string[];
  desiredOutcome: string;
  exclusions: string[];
  missingDetails: string[];
  conflictNotes: string[];
}

export function IntentionsPage() {
  const { pathname } = useLocation();
  const { id: paramId } = useParams();
  const navigate = useNavigate();
  const { pushToast } = useToast();

  const [tab, setTab] = useState<'intents' | 'offers'>('intents');
  const [intents, setIntents] = useState<IntentRecord[]>([]);
  const [offers, setOffers] = useState<OfferRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<IntentRecord | null>(null);

  const [builderOpen, setBuilderOpen] = useState(pathname.endsWith('/new'));
  const [rawPrompt, setRawPrompt] = useState('');
  const [extracting, setExtracting] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState('founder');
  const [desiredRelationship, setDesiredRelationship] = useState('Exploratory strategic connection');
  const [industries, setIndustries] = useState('');
  const [geographies, setGeographies] = useState('');
  const [seniority, setSeniority] = useState('Founder / C-Level');
  const [expertise, setExpertise] = useState('');
  const [desiredOutcome, setDesiredOutcome] = useState('Mutually approved introductory call');
  const [exclusions, setExclusions] = useState('');
  const [priority, setPriority] = useState<'high' | 'medium' | 'low'>('high');
  const [autonomy, setAutonomy] = useState(1);
  const [expiresAt, setExpiresAt] = useState('');
  const [savingIntent, setSavingIntent] = useState(false);

  const [offerOpen, setOfferOpen] = useState(false);
  const [offTitle, setOffTitle] = useState('');
  const [offCategory, setOffCategory] = useState('advisory');
  const [offDesc, setOffDesc] = useState('');
  const [offIndustries, setOffIndustries] = useState('');
  const [offAvailability, setOffAvailability] = useState('2 introductions per month');
  const [offVisibility, setOffVisibility] = useState<'public' | 'approved_network' | 'private_agent'>('approved_network');
  const [savingOffer, setSavingOffer] = useState(false);

  useEffect(() => {
    if (pathname.endsWith('/new')) setBuilderOpen(true);
  }, [pathname]);

  const loadReqRef = useRef(0);
  const load = useCallback(async () => {
    const reqId = ++loadReqRef.current;
    setLoading(true);
    setError(null);
    try {
      const [iRes, oRes] = await Promise.all([
        apiJson<{ intents: IntentRecord[] }>('/api/v1/intents'),
        apiJson<{ offers: OfferRecord[] }>('/api/v1/offers'),
      ]);
      if (loadReqRef.current !== reqId) return;
      setIntents(iRes.intents);
      setOffers(oRes.offers);
      if (paramId && paramId !== 'new') {
        const found = iRes.intents.find((x) => x.id === paramId);
        if (found) setSelected(found);
      }
    } catch (err) {
      if (loadReqRef.current !== reqId) return;
      setError(err instanceof Error ? err.message : 'Unable to load intentions.');
    } finally {
      if (loadReqRef.current === reqId) setLoading(false);
    }
  }, [paramId]);

  useEffect(() => {
    void load();
  }, [load]);

  const validation = useMemo(
    () =>
      validateIntentDraft({
        title,
        description,
        category,
        desiredRelationship,
        industries: parseCsvList(industries),
        geographies: parseCsvList(geographies),
        desiredOutcome,
        exclusions: parseCsvList(exclusions),
        autonomyLevel: autonomy,
        expiresAt: expiresAt || null,
      }),
    [title, description, category, desiredRelationship, industries, geographies, desiredOutcome, exclusions, autonomy, expiresAt],
  );

  const handleExtract = async () => {
    if (rawPrompt.trim().length < 10) {
      pushToast('Enter at least 10 characters to structure with AI.', 'info');
      return;
    }
    setExtracting(true);
    try {
      const res = await apiJson<{ extracted: ExtractedIntent; model: string }>('/api/v1/intents/extract', {
        method: 'POST',
        body: JSON.stringify({ prompt: rawPrompt }),
      });
      const ex = res.extracted;
      setTitle(ex.title || '');
      setDescription(ex.description || '');
      setCategory(ex.category || 'founder');
      setDesiredRelationship(ex.desiredRelationship || 'Strategic peer');
      setIndustries((ex.industries || []).join(', '));
      setGeographies((ex.geographies || []).join(', '));
      setSeniority(ex.seniority || 'Partner / C-Level');
      setExpertise((ex.expertise || []).join(', '));
      setDesiredOutcome(ex.desiredOutcome || '');
      setExclusions((ex.exclusions || []).join(', '));
      pushToast(`Draft populated by ${res.model}. Review before saving.`, 'ok');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'AI extraction unavailable.', 'danger');
    } finally {
      setExtracting(false);
    }
  };

  const resetBuilder = () => {
    setRawPrompt('');
    setTitle('');
    setDescription('');
    setIndustries('');
    setGeographies('');
    setExpertise('');
    setExclusions('');
    setExpiresAt('');
  };

  const handleCreateIntent = async (e: FormEvent) => {
    e.preventDefault();
    if (!validation.valid) {
      pushToast('Resolve missing fields or conflicts before saving.', 'danger');
      return;
    }
    setSavingIntent(true);
    try {
      await apiJson('/api/v1/intents', {
        method: 'POST',
        body: JSON.stringify({
          title,
          rawPrompt: rawPrompt || description,
          description,
          category,
          desiredRelationship,
          industries: parseCsvList(industries),
          geographies: parseCsvList(geographies),
          seniority,
          expertise: parseCsvList(expertise),
          desiredOutcome,
          priority,
          autonomyLevel: autonomy,
          expiresAt: expiresAt || null,
          exclusions: parseCsvList(exclusions).map((value) => ({ type: 'industry', value })),
        }),
      });
      pushToast('Standing intention saved.');
      setBuilderOpen(false);
      resetBuilder();
      if (pathname.endsWith('/new')) navigate('/app/intentions', { replace: true });
      await load();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to save intention.', 'danger');
    } finally {
      setSavingIntent(false);
    }
  };

  const toggleStatus = async (intent: IntentRecord) => {
    const next = intent.status === 'active' ? 'paused' : 'active';
    try {
      await apiJson(`/api/v1/intents/${intent.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: next }),
      });
      pushToast(`Intention ${next}.`);
      await load();
      if (selected?.id === intent.id) setSelected({ ...intent, status: next });
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to update intention status.', 'danger');
    }
  };

  const deleteIntent = async (id: string) => {
    try {
      await apiJson(`/api/v1/intents/${id}`, { method: 'DELETE' });
      pushToast('Intention deleted.', 'info');
      if (selected?.id === id) setSelected(null);
      await load();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to delete intention.', 'danger');
    }
  };

  const handleRunDiscovery = async (intentId: string) => {
    try {
      const res = await apiJson<{ candidatesFound: number; suppressedCount: number }>('/api/v1/discover/run', {
        method: 'POST',
        body: JSON.stringify({ intentId, mode: 'intent' }),
      });
      pushToast(`Discovery complete: ${res.candidatesFound} eligible matches (${res.suppressedCount} suppressed).`);
      navigate('/app/matches');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Discovery run failed.', 'danger');
    }
  };

  const handleCreateOffer = async (e: FormEvent) => {
    e.preventDefault();
    setSavingOffer(true);
    try {
      await apiJson('/api/v1/offers', {
        method: 'POST',
        body: JSON.stringify({
          title: offTitle,
          category: offCategory,
          description: offDesc,
          industries: parseCsvList(offIndustries),
          availability: offAvailability,
          visibility: offVisibility,
        }),
      });
      pushToast('Reciprocal offer published.');
      setOfferOpen(false);
      setOffTitle('');
      setOffDesc('');
      setOffIndustries('');
      await load();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to save offer.', 'danger');
    } finally {
      setSavingOffer(false);
    }
  };

  const deleteOffer = async (id: string) => {
    await apiJson(`/api/v1/offers/${id}`, { method: 'DELETE' });
    pushToast('Offer removed.', 'info');
    await load();
  };

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Objectives & Reciprocity"
        title="Intentions & Offers"
        description="Declare who you want to meet and what you can offer in return. Live validation flags missing criteria and conflicting exclusions."
        actions={
          <>
            <Button variant="secondary" size="sm" onClick={() => setOfferOpen(true)}>
              <Plus className="h-3.5 w-3.5" />
              <span>New offer</span>
            </Button>
            <Button variant="primary" size="sm" onClick={() => setBuilderOpen(true)}>
              <Plus className="h-3.5 w-3.5" />
              <span>New intention</span>
            </Button>
          </>
        }
      />

      <Tabs
        value={tab}
        onChange={(v) => setTab(v as 'intents' | 'offers')}
        items={[
          { value: 'intents', label: 'Standing intentions', count: intents.length },
          { value: 'offers', label: 'What I offer', count: offers.length },
        ]}
      />

      {error && <Alert tone="danger">{error}</Alert>}

      {loading ? (
        <Skeleton className="h-64 w-full" />
      ) : tab === 'intents' ? (
        intents.length === 0 ? (
          <EmptyState
            title="No standing intentions yet"
            description="Describe one high-value relationship objective so your personal agent can evaluate authorized candidates privately."
            action={<Button size="sm" onClick={() => setBuilderOpen(true)}>Create first intention</Button>}
          />
        ) : (
          <div className="space-y-6">
            <IntentConstellation intents={intents} onSelect={(i) => setSelected(i)} />

            <Surface padding="none" className="divide-y divide-line">
              {intents.map((intent) => (
                <div key={intent.id} className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0 space-y-1">
                    <MetaLine
                      items={[
                        formatCategory(intent.category),
                        `${intent.priority} priority`,
                        `Autonomy L${intent.autonomyLevel}`,
                        intent.industries.join(', ') || 'Any sector',
                        intent.geographies.join(', ') || 'Any region',
                        intent.isDemo && 'Demo',
                      ]}
                    />
                    <button
                      type="button"
                      onClick={() => setSelected(intent)}
                      className="text-left text-sm font-semibold text-ink hover:text-accent cursor-pointer"
                    >
                      {intent.title}
                    </button>
                    <p className="text-xs text-ink-secondary">{intent.desiredOutcome}</p>
                    {intent.exclusions.length > 0 && (
                      <p className="text-[11px] text-ink-muted">
                        Excluded: {intent.exclusions.map((e) => e.value).join(', ')}
                      </p>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <StatusLine
                      tone={intent.status === 'active' ? 'ok' : intent.status === 'paused' ? 'warn' : 'neutral'}
                      label={intent.status}
                    />
                    <Button size="sm" variant="secondary" onClick={() => handleRunDiscovery(intent.id)}>
                      Run discovery
                    </Button>
                    <Button size="sm" variant="ghost" aria-label="Toggle pause" onClick={() => toggleStatus(intent)}>
                      {intent.status === 'active' ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                    </Button>
                    <Button size="sm" variant="ghost" aria-label="Delete intention" onClick={() => deleteIntent(intent.id)}>
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              ))}
            </Surface>
          </div>
        )
      ) : offers.length === 0 ? (
        <EmptyState
          title="No offers published yet"
          description="Great introductions are mutual. Share what expertise, capital, or introductions you can extend under explicit visibility limits."
          action={<Button size="sm" onClick={() => setOfferOpen(true)}>Add an offer</Button>}
        />
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {offers.map((off) => (
            <Surface key={off.id} className="flex flex-col justify-between gap-4">
              <div className="space-y-2">
                <MetaLine items={[formatCategory(off.category), off.visibility.replace(/_/g, ' '), off.availability]} />
                <h2 className="text-sm font-semibold text-ink">{off.title}</h2>
                <p className="text-xs leading-relaxed text-ink-secondary">{off.description}</p>
              </div>
              <div className="flex justify-end border-t border-line pt-3">
                <Button size="sm" variant="ghost" onClick={() => deleteOffer(off.id)}>
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Remove</span>
                </Button>
              </div>
            </Surface>
          ))}
        </div>
      )}

      {/* Selected Intent Detail Dialog */}
      <Dialog
        open={Boolean(selected)}
        onClose={() => setSelected(null)}
        title={selected?.title || ''}
        description={selected ? `${formatCategory(selected.category)} · Created ${formatDate(selected.createdAt)}` : ''}
        footer={
          selected && (
            <>
              <Button variant="ghost" onClick={() => setSelected(null)}>Close</Button>
              <Button variant="primary" onClick={() => handleRunDiscovery(selected.id)}>
                Run discovery now
              </Button>
            </>
          )
        }
      >
        {selected && (
          <div className="space-y-4 text-xs leading-relaxed text-ink-secondary">
            <p>{selected.description}</p>
            <dl className="grid grid-cols-2 gap-3 border-t border-line pt-4">
              <div><dt className="text-ink-muted">Desired relationship</dt><dd className="font-medium text-ink">{selected.desiredRelationship}</dd></div>
              <div><dt className="text-ink-muted">Desired outcome</dt><dd className="font-medium text-ink">{selected.desiredOutcome}</dd></div>
              <div><dt className="text-ink-muted">Industries</dt><dd className="font-medium text-ink">{selected.industries.join(', ') || 'Any'}</dd></div>
              <div><dt className="text-ink-muted">Geographies</dt><dd className="font-medium text-ink">{selected.geographies.join(', ') || 'Any'}</dd></div>
              <div><dt className="text-ink-muted">Autonomy</dt><dd className="font-medium text-ink">Level {selected.autonomyLevel}</dd></div>
              <div><dt className="text-ink-muted">Disclosure</dt><dd className="font-medium text-ink">{selected.disclosurePermission.replace(/_/g, ' ')}</dd></div>
            </dl>
          </div>
        )}
      </Dialog>

      {/* New Intention Dialog */}
      <Dialog
        open={builderOpen}
        onClose={() => {
          setBuilderOpen(false);
          if (pathname.endsWith('/new')) navigate('/app/intentions', { replace: true });
        }}
        title="New standing intention"
        description="Optionally paste a plain-language goal for AI structuring, or fill the criteria directly."
        maxWidth="max-w-2xl"
      >
        <form onSubmit={handleCreateIntent} className="space-y-5">
          <div className="space-y-2 rounded-[5px] border border-line bg-surface-muted/60 p-4">
            <Field label="Natural-language goal (optional AI structuring)">
              <Textarea
                rows={2}
                value={rawPrompt}
                onChange={(e) => setRawPrompt(e.target.value)}
                placeholder="e.g., Looking to meet European Series A founders building grid-scale battery storage with utility pilots. Exclude crypto and consumer hardware."
              />
            </Field>
            <Button size="sm" variant="secondary" loading={extracting} onClick={handleExtract}>
              <Sparkles className="h-3.5 w-3.5" />
              <span>Structure with Gemini</span>
            </Button>
          </div>

          <Field label="Objective title" required>
            <Input required value={title} onChange={(e) => setTitle(e.target.value)} placeholder="European Series A grid-storage founders" />
          </Field>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Category" required>
              <Select value={category} onChange={(e) => setCategory(e.target.value)}>
                <option value="founder">Founder</option>
                <option value="investor">Investor</option>
                <option value="design_partner">Design partner</option>
                <option value="executive_hire">Executive hire</option>
                <option value="advisor">Advisor</option>
                <option value="research">Research</option>
                <option value="distribution">Distribution</option>
              </Select>
            </Field>
            <Field label="Desired relationship" required>
              <Input required value={desiredRelationship} onChange={(e) => setDesiredRelationship(e.target.value)} />
            </Field>
          </div>

          <Field label="Description" required>
            <Textarea required rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
          </Field>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Target industries (comma-separated)">
              <Input value={industries} onChange={(e) => setIndustries(e.target.value)} placeholder="Climate Tech, Energy Storage" />
            </Field>
            <Field label="Geographies (comma-separated)">
              <Input value={geographies} onChange={(e) => setGeographies(e.target.value)} placeholder="Europe, DACH, UK" />
            </Field>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Exclusions (comma-separated)" hint="Checked against industries & geographies for conflicts.">
              <Input value={exclusions} onChange={(e) => setExclusions(e.target.value)} placeholder="Crypto, Consumer Hardware" />
            </Field>
            <Field label="Desired outcome" required>
              <Input required value={desiredOutcome} onChange={(e) => setDesiredOutcome(e.target.value)} />
            </Field>
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Priority">
              <Select value={priority} onChange={(e) => setPriority(e.target.value as 'high' | 'medium' | 'low')}>
                <option value="high">High</option>
                <option value="medium">Medium</option>
                <option value="low">Low</option>
              </Select>
            </Field>
            <Field label="Autonomy (0–3)">
              <Select value={String(autonomy)} onChange={(e) => setAutonomy(Number(e.target.value))}>
                <option value="0">L0 · Manual</option>
                <option value="1">L1 · Assisted</option>
                <option value="2">L2 · Private A2A</option>
                <option value="3">L3 · Conditional</option>
              </Select>
            </Field>
            <Field label="Expiration date">
              <Input type="date" value={expiresAt} onChange={(e) => setExpiresAt(e.target.value)} />
            </Field>
          </div>

          {(validation.conflicts.length > 0 || (title.length > 0 && validation.missingFields.length > 0)) && (
            <Alert tone="danger" title="Validation issues">
              <ul className="list-disc pl-4 space-y-0.5">
                {validation.conflicts.map((c) => <li key={c}>{c}</li>)}
                {title.length > 0 && validation.missingFields.map((m) => <li key={m}>Missing: {m}</li>)}
              </ul>
            </Alert>
          )}
          {validation.valid && validation.warnings.length > 0 && (
            <Alert tone="info">
              {validation.warnings.join(' ')}
            </Alert>
          )}

          <div className="flex justify-end gap-2 border-t border-line pt-4">
            <Button
              variant="ghost"
              onClick={() => {
                setBuilderOpen(false);
                if (pathname.endsWith('/new')) navigate('/app/intentions', { replace: true });
              }}
            >
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={savingIntent} disabled={!validation.valid}>
              Save standing intention
            </Button>
          </div>
        </form>
      </Dialog>

      {/* New Offer Dialog */}
      <Dialog
        open={offerOpen}
        onClose={() => setOfferOpen(false)}
        title="Publish reciprocal offer"
        description="Specify what you are willing to contribute in a mutually approved introduction."
      >
        <form onSubmit={handleCreateOffer} className="space-y-4">
          <Field label="Offer title" required>
            <Input required value={offTitle} onChange={(e) => setOffTitle(e.target.value)} placeholder="EU Series A investor introductions" />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Category">
              <Select value={offCategory} onChange={(e) => setOffCategory(e.target.value)}>
                <option value="advisory">Advisory</option>
                <option value="investor">Capital / Investing</option>
                <option value="partnership">Partnership</option>
                <option value="research">Research</option>
                <option value="mentor">Mentorship</option>
              </Select>
            </Field>
            <Field label="Visibility">
              <Select value={offVisibility} onChange={(e) => setOffVisibility(e.target.value as 'public' | 'approved_network' | 'private_agent')}>
                <option value="approved_network">Approved network</option>
                <option value="public">Public</option>
                <option value="private_agent">Private agent only</option>
              </Select>
            </Field>
          </div>
          <Field label="Description" required>
            <Textarea required rows={3} value={offDesc} onChange={(e) => setOffDesc(e.target.value)} />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Industries">
              <Input value={offIndustries} onChange={(e) => setOffIndustries(e.target.value)} />
            </Field>
            <Field label="Availability">
              <Input value={offAvailability} onChange={(e) => setOffAvailability(e.target.value)} />
            </Field>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="ghost" onClick={() => setOfferOpen(false)}>Cancel</Button>
            <Button type="submit" variant="primary" loading={savingOffer}>Save offer</Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
