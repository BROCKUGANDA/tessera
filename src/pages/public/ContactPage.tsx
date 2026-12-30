import { useState, type FormEvent } from 'react';
import { CheckCircle2, Mail, ShieldCheck } from 'lucide-react';
import { PublicShell } from '../../components/layout/PublicShell';
import { Alert, Button, Field, Input, Select, Textarea } from '../../components/ui';
import { founderContactEmail } from '../../seo/site';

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
  const [confirmation, setConfirmation] = useState<{ id: string; message: string; confirmationQueued?: boolean } | null>(null);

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
      setConfirmation({ id: data.id, message: data.message || 'Your request has been recorded.', confirmationQueued: Boolean((data as { confirmationQueued?: boolean }).confirmationQueued) });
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
      <section className="salon-grain relative overflow-hidden border-b border-salon-ivory/10 py-16 text-salon-ivory sm:py-20">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-24 -top-24 h-72 w-72 rounded-full bg-salon-gold/10 blur-3xl"
        />
        <div className="relative mx-auto max-w-[1200px] px-5 sm:px-6 lg:px-8">
          <div className="max-w-2xl space-y-4">
            <p className="text-xs font-semibold uppercase tracking-[0.16em] text-salon-gold">
              {isDemo ? 'Enterprise Briefing' : 'Contact'}
            </p>
            <h1 className="font-display text-3xl font-normal leading-[1.1] sm:text-5xl">
              {isDemo ? 'Request a private walkthrough.' : 'Speak with the Tessera team.'}
            </h1>
            <p className="text-base leading-relaxed text-salon-blush">
              {isDemo
                ? 'Tell us about your organization, governance requirements, and intended network scope. Every request is delivered directly to the founder and confirmed by email.'
                : 'Questions about architecture, partnerships, security reviews, or licensing? Send a concise note — it goes straight to the founder’s inbox.'}
            </p>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-1 text-xs text-salon-blush/80">
              <span className="inline-flex items-center gap-1.5">
                <ShieldCheck className="h-3.5 w-3.5 text-salon-gold" aria-hidden="true" />
                No newsletter enrollment
              </span>
              <span aria-hidden="true" className="text-salon-gold/50">·</span>
              <span>Replies usually within two business days</span>
            </div>
          </div>
        </div>
      </section>

      <section className="force-light bg-salon-ivory py-14 text-[#211B1D] sm:py-16">
        <div className="mx-auto grid max-w-[1200px] gap-10 px-5 sm:px-6 lg:grid-cols-12 lg:gap-12 lg:px-8">
          <div className="lg:col-span-7">
            {confirmation ? (
              <div className="space-y-4 rounded-[10px] border border-[#DFD2C5] bg-white p-6 shadow-[0_20px_50px_-36px_rgba(37,22,31,0.45)] sm:p-8">
                <span className="inline-flex h-11 w-11 items-center justify-center rounded-full bg-[#265C44]/10">
                  <CheckCircle2 className="h-6 w-6 text-[#265C44]" />
                </span>
                <h2 className="font-display text-2xl text-[#211B1D]">Inquiry sent to the founder</h2>
                <p className="text-sm leading-relaxed text-[#4E3D41]">{confirmation.message}</p>
                <div className="rounded-[6px] border border-[#E5D9CD] bg-[#F7F1EA] p-4 text-xs leading-relaxed text-[#4E3D41]">
                  <p>
                    {confirmation.confirmationQueued ? (
                      <>
                        A branded confirmation email is on its way to your inbox. If it does not arrive within a few
                        minutes, check spam or write directly to{' '}
                        <a href={`mailto:${founderContactEmail()}`} className="font-medium text-[#4B303B] underline">
                          {founderContactEmail()}
                        </a>
                        .
                      </>
                    ) : (
                      <>Your request is delivered directly to the founder's inbox; replies usually arrive within two business days.</>
                    )}
                  </p>
                  <p className="mt-2 font-mono text-[11px] text-[#614E53]">Reference: {confirmation.id}</p>
                </div>
                <Button variant="secondary" size="sm" onClick={() => setConfirmation(null)}>
                  Submit another note
                </Button>
              </div>
            ) : (
              <form
                onSubmit={handleSubmit}
                className="space-y-5 rounded-[10px] border border-[#DFD2C5] bg-white p-5 shadow-[0_20px_50px_-38px_rgba(37,22,31,0.4)] sm:p-8"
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
                <Button type="submit" variant="primary" size="lg" loading={submitting} className="w-full sm:w-auto">
                  {isDemo ? 'Submit briefing request' : 'Send inquiry'}
                </Button>
              </form>
            )}
          </div>

          <div className="space-y-5 text-sm text-[#4E3D41] lg:col-span-5">
            <div className="rounded-[10px] border border-[#4B303B]/15 bg-[#25161F] p-6 text-salon-ivory">
              <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-salon-gold">
                <Mail className="h-4 w-4" aria-hidden="true" />
                <span>Direct to the founder</span>
              </div>
              <a
                href={`mailto:${founderContactEmail()}`}
                className="mt-3 block font-display text-2xl text-salon-ivory underline decoration-salon-gold/50 underline-offset-4 transition-colors hover:text-salon-gold"
              >
                {founderContactEmail()}
              </a>
              <p className="mt-3 text-xs leading-relaxed text-salon-blush/80">
                Every contact, demo and compliance inquiry is delivered to this inbox and receives a
                branded confirmation email automatically.
              </p>
            </div>
            <div className="space-y-2 border-t border-[#CFC0B1] pt-5">
              <h2 className="text-base font-semibold text-[#211B1D]">What happens next</h2>
              <p className="leading-relaxed">
                Your note is saved to the operations queue and emailed immediately to{' '}
                <span className="font-medium text-[#211B1D]">{founderContactEmail()}</span>. You receive a
                branded confirmation with your reference ID. No drip sequence, newsletter enrollment or
                contact resale occurs.
              </p>
            </div>
            <div className="space-y-2 border-t border-[#CFC0B1] pt-5">
              <h2 className="text-base font-semibold text-[#211B1D]">Security & governance reviews</h2>
              <p className="leading-relaxed">
                Procurement teams can also request a DPA or security architecture pack from the{' '}
                <a href="/trust" className="font-medium text-[#4B303B] underline underline-offset-2">
                  Trust Center
                </a>
                .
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
