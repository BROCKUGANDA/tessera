import test from 'node:test';
import assert from 'node:assert/strict';
import { FOUNDER_EMAIL, cleanHeader, escHtml, fireAndForget, renderEmailShell, supportOpsEmail } from './email.ts';

test('founder notifications default to founder@aiazimara.com', () => {
  const previousFounder = process.env['FOUNDER_EMAIL'];
  const previousOps = process.env['SUPPORT_OPS_EMAIL'];
  try {
    delete process.env['FOUNDER_EMAIL'];
    delete process.env['SUPPORT_OPS_EMAIL'];
    assert.equal(supportOpsEmail(), FOUNDER_EMAIL);
    process.env['SUPPORT_OPS_EMAIL'] = 'ops-override@example.com';
    assert.equal(supportOpsEmail(), 'ops-override@example.com');
    process.env['FOUNDER_EMAIL'] = 'founder-override@example.com';
    assert.equal(supportOpsEmail(), 'founder-override@example.com');
  } finally {
    if (previousFounder === undefined) delete process.env['FOUNDER_EMAIL'];
    else process.env['FOUNDER_EMAIL'] = previousFounder;
    if (previousOps === undefined) delete process.env['SUPPORT_OPS_EMAIL'];
    else process.env['SUPPORT_OPS_EMAIL'] = previousOps;
  }
});

test('email shell is branded, responsive and escapes untrusted title/preheader content', () => {
  const html = renderEmailShell({
    eyebrow: 'Inquiry Received',
    title: 'Hello <script>alert(1)</script>',
    preheader: 'Preview "quoted" & <b>bold</b>',
    bodyHtml: '<p>Trusted body</p>',
    ctaLabel: 'Open',
    ctaUrl: 'https://tessera.aiazimara.com/',
  });
  assert.ok(html.includes('<!DOCTYPE html>'));
  assert.ok(html.includes('#25161F'));
  assert.ok(html.includes('#C69B73'));
  assert.ok(html.includes('@media (max-width:620px)'));
  assert.ok(html.includes('prefers-color-scheme: dark'));
  assert.ok(html.includes('founder@aiazimara.com'));
  assert.ok(html.includes('Hello &lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(!html.includes('<script>alert(1)</script>'));
  assert.ok(html.includes('Preview &quot;quoted&quot; &amp; &lt;b&gt;bold&lt;/b&gt;'));
});

test('escaping and header cleaning neutralize markup and header injection', () => {
  assert.equal(escHtml(`<a href="x">'&'</a>`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
  assert.equal(cleanHeader('Subject\r\nBcc: attacker@example.com'), 'Subject Bcc: attacker@example.com');
});

test('fireAndForget dispatches asynchronously and absorbs rejections', async () => {
  const previousKey = process.env['RESEND_API_KEY'];
  delete process.env['RESEND_API_KEY'];
  try {
    let called = false;
    fireAndForget('test-rejection', async () => {
      called = true;
      throw new Error('provider down');
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(called, true);
  } finally {
    if (previousKey === undefined) delete process.env['RESEND_API_KEY'];
    else process.env['RESEND_API_KEY'] = previousKey;
  }
});
