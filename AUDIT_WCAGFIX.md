# AUDIT_WCAGFIX.md — Tessera WCAG medium-severity fixes applied

**Repo:** Tessera (AI Azimara) · **Base:** AUDIT_WCAG.md (static audit, 2026-12-19)
**Scope:** medium-severity (MED) findings only, per fix brief. HIGH systematic items (Field label association ×156, interactive SVG inside `role="img"`) intentionally untouched — separate high-severity pass.
**Gates:** `npm test` 34/34 pass · `npm run lint` (tsc --noEmit) clean · `npm run build` (vite) succeeds.

---

## 1. Focus ring contrast, light theme — 2.4.11 (was FAIL)

Global `:focus-visible` ring was champagne `#C69B73` 2px / offset 2px: 2.25:1 on ivory, 2.52:1 on white (<3:1).

**Fix (design tokens, theme-scoped, no width/offset change):** new `--ts-focus-ring` token.
- Light (`:root`, `.force-light`): darker champagne `#B07A4D` — ivory **3.26:1**, white **3.66:1**, surface-muted 3.02:1, aubergine sidebar 4.73:1, wine button 3.21:1 — all ≥3:1 PASS.
- Dark (`.dark`): champagne `#C69B73` kept — aubergine 6.87:1, dark-surface 7.04:1, dark-canvas 7.52:1 PASS (unchanged, already passing).
- `:focus-visible { outline: 2px solid var(--ts-focus-ring); outline-offset: 2px; }`

Known edge (reported, not regressed vs audit sample): ring over federated-orbit burgundy `#5F3B49` node fill is 2.6:1 in light theme (champagne was 3.78:1); bronze org-node fills were already failing with champagne (2.11:1) and stay failing (1.45:1). No single ring color passes light canvas + all node fills at 3:1.

## 2. Focus outlines restored — 2.4.7 (was FAIL MED)

- `src/components/layout/CommandPalette.tsx:261` search input: dropped `focus:outline-none`; global `:focus-visible` ring now shows (input already carries `aria-label`).
- `src/components/ui/index.tsx:85` `inputBase` (Input/Textarea/Select): dropped `focus:outline-none`. Previously focus left only a 1px border change `#C5B3A2→#4B303B` (5.79:1 change-of-contrast OK, but 1px < 2px area exception unmet). Global 2px ring now satisfies the area exception; `focus:border-accent` kept.
- `src/components/signature/RelationshipOrbit.tsx:246` node `<g role="button" tabIndex={0}>`: dropped `focus:outline-none`, added `orbit-node` class + always-rendered `<circle class="node-focus-ring" r={r+7} stroke-width 2>`. CSS in `src/index.css`: base `stroke: transparent`, `.orbit-node:focus-visible circle.node-focus-ring { stroke: var(--ts-focus-ring) }`; rect outline suppressed on the `g` so the node circle is the indicator. Focus ring now visible on every node, not only selected/on-path (selection ring r+5 champagne untouched).

## 3. Keyboard-accessible file input — 2.1.1 (was FAIL MED)

`src/pages/app/IntegrationsPage.tsx:483-491` (was :482): `type="file" className="hidden"` inside `<label>` was display:none → no keyboard path. Replaced label wrapper with a real `<button type="button">Choose file</button>` (same border/hover design) that calls `fileInputRef.current?.click()`; hidden input kept with `ref`, `onChange` unchanged, `aria-hidden tabIndex={-1}` so AT exposes the button only. Enter/Space activate natively; SR name "Choose file".

## 4. Placeholder contrast — 1.4.3 (was FAIL)

`inputBase` placeholder was `ink-muted/75` → over white ≈`#887A7E` **4.09:1 FAIL**, over ivory ≈3.8:1 FAIL (dark 5.27:1 pass).

**Fix:** `placeholder:text-ink-muted` (full opacity, existing muted token — the darker muted token; design-doc muted-on-light replacement `#5C4B4F` is nearly identical luminance, `#614E53` chosen to avoid a new token).
- Light: white **7.71:1**, ivory **6.88:1** PASS.
- Dark: solid `ink-muted` dark `#C2AFA9` on dark-surface **8.44:1** PASS (was 5.27:1 via /75 blend; token swap keeps it passing, placeholder reads slightly lighter in dark mode).
- CommandPalette search input already used full `ink-muted` (pass) — unchanged.

## 5. Light border `line-strong` contrast — 1.4.11 (was FAIL)

`--ts-line-strong` light `#C5B3A2`: white 2.03:1, ivory 1.81:1 (<3:1).

**Fix:** light token → warm taupe `#967C6A` (same family, darker) in `:root`, `.force-light` (`--ts-*` and `--color-*`): white **3.9:1**, ivory **3.48:1**, surface-muted 3.22:1 PASS. Dark theme `#5E4253` unchanged (not flagged).
Note: `--ts-line` `#DFD2C5` hairlines (cards/rows, 1.48:1 on white) left as-is — decorative hairlines outside the flagged `line-strong` fix; raise separately if the re-audit counts them.

## 6. `aria-pressed` visual state — 4.1.2 MED (was FAIL)

- `src/pages/app/IntroductionsPage.tsx:653` 1–5 rating buttons: `aria-pressed={feedbackRating === n}`.
- `src/components/signature/IntroductionRoom.tsx:209` same rating group: `aria-pressed={rating === n}`.
- `src/pages/public/SubPages.tsx:524/534` billing-cycle Monthly/Annual: `aria-pressed={billingCycle === 'monthly' | 'annual'}`.
Visual selected state unchanged; state now exposed to AT.

## 7. Pricing table row headers — 1.3.1 MED (was FAIL)

`src/pages/public/SubPages.tsx:635` pricing comparison rows: row-label cells `<td>` → `<th scope="row">` (same classes: px-5 py-3.5 font-medium text-[#211B1D]; table inherits text-left). Column `<th>`s untouched; other tables' missing `scope` left per LOW/advisory scope of this pass.

## 8. Field-level error wiring — 3.3.1/3.3.2 MED (was FAIL)

- `src/components/ui/index.tsx` `Field`: `error` prop now wires the control — `aria-invalid={true}` + `aria-describedby={errorId}` via the existing `cloneElement` id pass-through (id association unchanged), and the error `<p>` gets `id={errorId} role="alert"`. `error` type widened `string | null`. When error clears, aria props are omitted.
- `src/pages/org/CheckoutPage.tsx:695-696/703` promo code: inline `promoError` `<p>` unannounced → Input gets `aria-invalid={!!promoError}` + `aria-describedby={promoError ? 'promo-error' : undefined}`, error `<p id="promo-error" role="alert">`.
- `src/pages/public/PublicExtrasPage.tsx:84` unannounced page error `<div>` → `role="alert"` (visual unchanged).
- `src/pages/auth/AuthPages.tsx:494` SSO org field: external unannounced `ssoError` `<p>` moved into `Field error={ssoError}` (auto aria wiring + alert); `ssoFailure` message `<p role="alert">`.
- Page-level `Alert tone="danger"` role=alert usages were already PASS; WorkspaceHubs error surfaces use Alert (pass) — untouched.

---

## Files changed
`src/index.css` · `src/components/ui/index.tsx` · `src/components/layout/CommandPalette.tsx` · `src/components/signature/RelationshipOrbit.tsx` · `src/pages/app/IntegrationsPage.tsx` · `src/pages/app/IntroductionsPage.tsx` · `src/components/signature/IntroductionRoom.tsx` · `src/pages/public/SubPages.tsx` · `src/pages/public/PublicExtrasPage.tsx` · `src/pages/org/CheckoutPage.tsx` · `src/pages/auth/AuthPages.tsx`

## Residual (out of MED scope, noted)
HIGH Field label association ×156, interactive `<g role="button">` inside `role="img"` SVG, unnamed switch IntroductionRoom.tsx:90, Chip generic aria-label, Progress name, auth skip-links, autocomplete 1.3.5 — not applied here.
