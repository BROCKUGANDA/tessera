import { useState, type FormEvent } from 'react';
import { CheckCircle2 } from 'lucide-react';
import { PublicShell } from '../../components/layout/PublicShell';
import { Alert, Button, Field, Input, Select, Textarea } from '../../components/ui';

export function ContactPage({ mode }: { mode: 'contact' | 'demo' }) {
  const isDemo = mode === 'demo';
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [organizationName, setOrganizationName] = useState('');
  const [roleTitle, setRoleTitle] = useState('');
  const [audience, setAudience] = useState('Investors & Funds');
  const [message, setMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<{ id: string; message: string } | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch('/api/public/contact', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requestType: isDemo ? 'demo' : 'contact',
          fullName,
          email,
          organizationName,
          roleTitle,
          audience,
          message,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { id?: string; message?: string; error?: string };
      if (!res.ok || !data.id) {
        throw new Error(data.error || 'Unable to submit your request.');
      }
      setConfirmation({ id: data.id, message: data.message || 'Your request has been recorded.' });
      setFullName('');
      setEmail('');
      setOrganizationName('');
      setRoleTitle('');
      setMessage('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit your request.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <PublicShell>
      <section className="salon-grain border-b border-salon-ivory/10 py-16 text-salon-ivory">
        <div className="mx-auto max-w-[1200px] px-6 lg:px-8">
          <div className="max-w-2xl space-y-4">
            <p className="text-xs font-semibold uppercase tracking-[0.16em] text-salon-gold">
              {isDemo ? 'Enterprise Briefing' : 'Contact'}
            </p>
            <h1 className="font-display text-3xl font-normal sm:text-5xl">
              {isDemo ? 'Request a private walkthrough.' : 'Speak with the Tessera team.'}
            </h1>
            <p className="text-base leading-relaxed text-salon-blush">
              {isDemo
                ? 'Tell us about your organization, governance requirements, and intended network scope. Requests are saved directly for the AI Azimara team.'
                : 'Questions about architecture, partnerships, security reviews, or licensing? Send a concise note below.'}
            </p>
          </div>
        </div>
      </section>

      <section className="force-light bg-salon-ivory py-16 text-[#211B1D]">
        <div className="mx-auto grid max-w-[1200px] gap-12 px-6 lg:grid-cols-12 lg:px-8">
          <div className="lg:col-span-7">
            {confirmation ? (
              <div className="rounded-[6px] border border-[#DFD2C5] bg-white p-8 space-y-4">
                <CheckCircle2 className="h-6 w-6 text-[#265C44]" />
                <h2 className="font-display text-2xl text-[#211B1D]">Inquiry recorded</h2>
                <p className="text-sm leading-relaxed text-[#4E3D41]">{confirmation.message}</p>
                <p className="font-mono text-xs text-[#614E53]">Reference: {confirmation.id}</p>
                <Button variant="secondary" size="sm" onClick={() => setConfirmation(null)}>
                  Submit another note
                </Button>
              </div>
            ) : (
              <form
                onSubmit={handleSubmit}
                className="space-y-5 rounded-[6px] border border-[#DFD2C5] bg-white p-6 sm:p-8"
              >
                {error && <Alert tone="danger">{error}</Alert>}
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Full name" required>
                    <Input
                      required
                      minLength={2}
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      placeholder="Clara Vance"
                    />
                  </Field>
                  <Field label="Work email" required>
                    <Input
                      required
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="clara@organization.com"
                    />
                  </Field>
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Organization">
                    <Input
                      value={organizationName}
                      onChange={(e) => setOrganizationName(e.target.value)}
                      placeholder="Meridian Capital Partners"
                    />
                  </Field>
                  <Field label="Role / title">
                    <Input
                      value={roleTitle}
                      onChange={(e) => setRoleTitle(e.target.value)}
                      placeholder="Managing Partner"
                    />
                  </Field>
                </div>
                <Field label="Primary focus">
                  <Select value={audience} onChange={(e) => setAudience(e.target.value)}>
                    <option>Investors & Funds</option>
                    <option>Founders & Executives</option>
                    <option>Enterprise Teams</option>
                    <option>Private Communities</option>
                    <option>Talent & Advisors</option>
                    <option>Security / Partnership Inquiry</option>
                  </Select>
                </Field>
                <Field label="How can we help?" required>
                  <Textarea
                    required
                    minLength={10}
                    rows={5}
                    value={message}
                    onChange={(e) => setMessage(e.target.value)}
                    placeholder="Share your team size, priority use case, and any governance requirements."
                  />
                </Field>
                <Button type="submit" variant="primary" size="lg" loading={submitting}>
                  {isDemo ? 'Submit briefing request' : 'Send inquiry'}
                </Button>
              </form>
            )}
          </div>

          <div className="space-y-6 text-sm text-[#4E3D41] lg:col-span-5">
            <div className="space-y-2 border-t border-[#CFC0B1] pt-5">
              <h2 className="text-base font-semibold text-[#211B1D]">What happens next</h2>
              <p className="leading-relaxed">
                Submissions persist directly to the platform database for review inside AI
                Azimara’s operations console. No automated drip sequence or third-party newsletter
                enrollment occurs.
              </p>
            </div>
            <div className="space-y-2 border-t border-[#CFC0B1] pt-5">
              <h2 className="text-base font-semibold text-[#211B1D]">Parent company</h2>
              <p>AI Azimara · Enterprise Relationship Intelligence Venture</p>
            </div>
          </div>
        </div>
      </section>
    </PublicShell>
  );
}
