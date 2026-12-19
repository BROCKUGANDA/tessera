import { useEffect, useState } from 'react';
import { Eye, EyeOff, Save } from 'lucide-react';
import { useAuth } from '../../lib/auth';
import { apiJson } from '../../lib/firebase';
import { parseCsvList } from '../../lib/format';
import { VISIBILITY_TIER_INFO, type VisibilityTier } from '../../domain/policyEngine';
import {
  Button,
  Field,
  Input,
  MetaLine,
  PageHeader,
  SegmentedControl,
  Select,
  Surface,
  Textarea,
  useToast,
} from '../../components/ui';

const VIS_FIELDS = [
  { key: 'bio', label: 'Executive bio' },
  { key: 'industries', label: 'Focus industries' },
  { key: 'regions', label: 'Regions' },
  { key: 'expertise', label: 'Expertise' },
  { key: 'activeProjects', label: 'Active projects' },
  { key: 'boundaries', label: 'Introduction boundaries' },
];

const PREVIEW_STAGES = [
  { value: 'public', label: 'Public preview' },
  { value: 'approved_network', label: 'Approved network' },
  { value: 'blind', label: 'Blind proposal' },
  { value: 'revealed', label: 'Mutual reveal' },
];

function isFieldVisibleAt(tier: VisibilityTier | undefined, stage: string): boolean {
  const t = tier ?? 'approved_network';
  if (t === 'never_match' || t === 'private_agent' || t === 'confidential_enterprise') return false;
  if (stage === 'public') return t === 'public';
  if (stage === 'approved_network') return t === 'public' || t === 'approved_network';
  if (stage === 'blind') return t === 'public' || t === 'approved_network';
  return true; // revealed
}

export function ProfilePage() {
  const { me, refreshMe } = useAuth();
  const { pushToast } = useToast();
  const p = me?.profile;

  const [fullName, setFullName] = useState(p?.fullName || '');
  const [title, setTitle] = useState(p?.title || '');
  const [org, setOrg] = useState(p?.currentOrganization || '');
  const [bio, setBio] = useState(p?.bio || '');
  const [industries, setIndustries] = useState((p?.industries || []).join(', '));
  const [regions, setRegions] = useState((p?.regions || []).join(', '));
  const [expertise, setExpertise] = useState((p?.expertise || []).join(', '));
  const [activeProjects, setActiveProjects] = useState((p?.activeProjects || []).join(', '));
  const [availability, setAvailability] = useState<'open' | 'selective' | 'paused'>(p?.availabilityStatus || 'selective');
  const [boundaries, setBoundaries] = useState(p?.boundaries || '');
  const [privateNotes, setPrivateNotes] = useState(p?.privateAgentNotes || '');
  const [neverMatch, setNeverMatch] = useState(p?.neverMatchNotes || '');
  const [fieldVis, setFieldVis] = useState<Record<string, VisibilityTier>>(
    (p?.fieldVisibility as Record<string, VisibilityTier>) || {
      bio: 'approved_network',
      industries: 'public',
      regions: 'public',
      expertise: 'public',
      activeProjects: 'private_agent',
      boundaries: 'approved_network',
    },
  );
  const [previewStage, setPreviewStage] = useState('blind');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!p) return;
    setFullName(p.fullName || '');
    setTitle(p.title || '');
    setOrg(p.currentOrganization || '');
    setBio(p.bio || '');
    setIndustries((p.industries || []).join(', '));
    setRegions((p.regions || []).join(', '));
    setExpertise((p.expertise || []).join(', '));
    setActiveProjects((p.activeProjects || []).join(', '));
    setAvailability(p.availabilityStatus || 'selective');
    setBoundaries(p.boundaries || '');
    setPrivateNotes(p.privateAgentNotes || '');
    setNeverMatch(p.neverMatchNotes || '');
    if (p.fieldVisibility) setFieldVis(p.fieldVisibility as Record<string, VisibilityTier>);
  }, [p]);

  const handleSave = async () => {
    setSaving(true);
    try {
      await apiJson('/api/v1/me/profile', {
        method: 'POST',
        body: JSON.stringify({
          fullName,
          title,
          currentOrganization: org,
          bio,
          industries: parseCsvList(industries),
          regions: parseCsvList(regions),
          expertise: parseCsvList(expertise),
          activeProjects: parseCsvList(activeProjects),
          availabilityStatus: availability,
          boundaries,
          privateAgentNotes: privateNotes,
          neverMatchNotes: neverMatch,
          fieldVisibility: fieldVis,
        }),
      });
      await refreshMe();
      pushToast('Profile and visibility classifications saved.');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to save profile.', 'danger');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Identity & Boundaries"
        title="Profile & Visibility"
        description="Assign an explicit five-tier visibility classification to every field and inspect how others view you at each disclosure stage."
        actions={
          <Button variant="primary" size="sm" loading={saving} onClick={handleSave}>
            <Save className="h-3.5 w-3.5" />
            <span>Save profile</span>
          </Button>
        }
      />

      <div className="grid gap-6 lg:grid-cols-12">
        <div className="space-y-6 lg:col-span-7">
          <Surface className="space-y-4">
            <h2 className="text-sm font-semibold text-ink">Core identity</h2>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Full name">
                <Input value={fullName} onChange={(e) => setFullName(e.target.value)} />
              </Field>
              <Field label="Title">
                <Input value={title} onChange={(e) => setTitle(e.target.value)} />
              </Field>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Organization">
                <Input value={org} onChange={(e) => setOrg(e.target.value)} />
              </Field>
              <Field label="Introduction availability">
                <Select value={availability} onChange={(e) => setAvailability(e.target.value as 'open' | 'selective' | 'paused')}>
                  <option value="open">Open to qualified introductions</option>
                  <option value="selective">Selective (high alignment only)</option>
                  <option value="paused">Paused</option>
                </Select>
              </Field>
            </div>
            <Field label="Executive bio">
              <Textarea rows={3} value={bio} onChange={(e) => setBio(e.target.value)} />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Industries">
                <Input value={industries} onChange={(e) => setIndustries(e.target.value)} />
              </Field>
              <Field label="Regions">
                <Input value={regions} onChange={(e) => setRegions(e.target.value)} />
              </Field>
            </div>
            <Field label="Expertise">
              <Input value={expertise} onChange={(e) => setExpertise(e.target.value)} />
            </Field>
            <Field label="Active projects">
              <Input value={activeProjects} onChange={(e) => setActiveProjects(e.target.value)} />
            </Field>
            <Field label="Boundaries & preferences">
              <Textarea rows={2} value={boundaries} onChange={(e) => setBoundaries(e.target.value)} />
            </Field>
          </Surface>

          <Surface className="space-y-4">
            <h2 className="text-sm font-semibold text-ink">Per-field visibility classification</h2>
            <div className="divide-y divide-line">
              {VIS_FIELDS.map((f) => (
                <div key={f.key} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between">
                  <span className="text-xs font-medium text-ink">{f.label}</span>
                  <Select
                    aria-label={`Visibility for ${f.label}`}
                    value={fieldVis[f.key] || 'approved_network'}
                    onChange={(e) => setFieldVis((prev) => ({ ...prev, [f.key]: e.target.value as VisibilityTier }))}
                    className="sm:w-64"
                  >
                    {Object.entries(VISIBILITY_TIER_INFO).map(([k, info]) => (
                      <option key={k} value={k}>{info.label}</option>
                    ))}
                  </Select>
                </div>
              ))}
            </div>
          </Surface>

          <Surface className="space-y-4">
            <h2 className="text-sm font-semibold text-ink">Private & excluded context</h2>
            <Field label="Private agent context" hint="Used only by your personal agent during evaluation. Never displayed to counterparties or administrators.">
              <Textarea rows={3} value={privateNotes} onChange={(e) => setPrivateNotes(e.target.value)} />
            </Field>
            <Field label="Never use for matching" hint="Strictly excluded from discovery, scoring, and external agent queries.">
              <Textarea rows={2} value={neverMatch} onChange={(e) => setNeverMatch(e.target.value)} />
            </Field>
          </Surface>
        </div>

        {/* Live Disclosure Stage Preview */}
        <div className="lg:col-span-5">
          <div className="sticky top-22 space-y-4">
            <Surface className="space-y-4">
              <div className="space-y-1">
                <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-warm">
                  Live Disclosure Preview
                </p>
                <p className="text-xs text-ink-muted">
                  Inspect what another participant sees under your current field classifications.
                </p>
              </div>
              <SegmentedControl items={PREVIEW_STAGES} value={previewStage} onChange={setPreviewStage} />

              <div className="space-y-4 border-t border-line pt-4">
                <div>
                  <p className="inline-flex items-center gap-1.5 text-xs font-medium text-tone-blind">
                    {previewStage === 'blind' ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5 text-tone-ok" />}
                    <span>
                      {previewStage === 'blind'
                        ? 'Name & employer withheld'
                        : previewStage === 'revealed'
                          ? 'Full agreed identity shown'
                          : 'Scoped directory view'}
                    </span>
                  </p>
                  <h3 className="mt-2 text-base font-semibold text-ink">
                    {previewStage === 'blind' ? `${title || 'Executive'} (Undisclosed)` : fullName || 'Your Name'}
                  </h3>
                  <MetaLine
                    items={[
                      previewStage === 'blind' ? 'Undisclosed organization' : org || 'Organization',
                      availability,
                    ]}
                  />
                </div>

                {[
                  { key: 'bio', label: 'Bio', val: bio },
                  { key: 'industries', label: 'Industries', val: industries },
                  { key: 'regions', label: 'Regions', val: regions },
                  { key: 'expertise', label: 'Expertise', val: expertise },
                  { key: 'activeProjects', label: 'Active projects', val: activeProjects },
                  { key: 'boundaries', label: 'Boundaries', val: boundaries },
                ].map((row) => {
                  const shown = isFieldVisibleAt(fieldVis[row.key], previewStage);
                  return (
                    <div key={row.key} className="border-t border-line pt-3">
                      <p className="text-[11px] font-medium text-ink-muted">{row.label}</p>
                      <p className={`mt-1 text-xs leading-relaxed ${shown ? 'text-ink-secondary' : 'italic text-ink-muted/75'}`}>
                        {shown ? row.val || '—' : `Withheld (${VISIBILITY_TIER_INFO[fieldVis[row.key] || 'approved_network'].label})`}
                      </p>
                    </div>
                  );
                })}

                <div className="border-t border-line pt-3 text-[11px] text-ink-muted">
                  Direct email address is always hidden until separately enabled inside an active introduction room.
                </div>
              </div>
            </Surface>
          </div>
        </div>
      </div>
    </div>
  );
}
