# AUDIT_WCAG.md — Tessera WCAG 2.2 AA Accessibility Audit (STATIC, REPORT ONLY)

**Repo:** Tessera (AI Azimara) · **Scope:** `src/pages/**`, `src/components/**`, design tokens in `src/index.css`
**Method:** static source audit of JSX/CSS. No runtime checks (focus order, focus traps, live reflow skipped per brief).
**Mandate:** REPORT ONLY — no code changes made. Trivially missing safe `aria-label` additions are listed but **not applied**.
**Date:** 2026-12-19 · **Level:** WCAG 2.2 AA

Contrast ratios computed with WCAG relative luminance (Python, REPL). Thresholds: normal text 4.5:1, large text (≥18pt bold / ≥24pt) 3:1, UI components/graphics 3:1.

---

## 1. Directive checklist — pass / fail per WCAG 2.2 AA success criterion (static sample)

| SC | Directive | Verdict (static sample) | Evidence / note |
|----|-----------|--------------------------|-----------------|
| 1.1.1 | Non-text content | **PASS (sampled)** | All `<EditorialImage>` alt strings descriptive (alt required prop, lib/assets.tsx) (e.g. HomePage.tsx:102,205,237…); decorative icons `aria-hidden="true"`; SVG map `role="img" aria-label` (RelationshipOrbit.tsx:160) |
| 1.3.1 | Info & relationships | **FAIL (HIGH)** | `Field` label association broken ×156 (dangling `htmlFor`, §3.1); unnamed `role="switch"` IntroductionRoom.tsx:90; interactive `<g role="button">` inside `role="img"` SVG hidden from AT (RelationshipOrbit.tsx:160/234); pricing table row labels are `<td>` not `<th scope="row">` (SubPages.tsx:632) |
| 1.3.5 | Identify input purpose (AA) | **FAIL (MED)** | `autoComplete` only 4×, all in AuthPages.tsx (364,375,386,499). ContactPage.tsx work-email / OnboardingPage fields lack `autocomplete` |
| 1.4.3 | Contrast (AA) | **PASS tokens / FAIL samples** | Token pairs pass (§2). Fails: light placeholder `ink-muted/75` 4.09:1 on white / 3.8:1 on ivory (ui/index.tsx:84) <4.5; taupe `#927C78` retired token 3.48:1 on ivory if used |
| 1.4.11 | Non-text contrast (AA) | **FAIL (sampled)** | `border-line-strong #C5B3A2` on white surface 2.03:1, on ivory 1.81:1 (<3); focus ring champagne on light bg 2.25–2.52:1 (<3) |
| 1.4.4 | Resize text | **PASS (static note)** | rem-based Tailwind scale; no fixed-px body text found in sample; runtime reflow skipped |
| 2.1.1 | Keyboard | **FAIL (MED)** | File upload input `className="hidden"` display:none, label not focusable → no keyboard path (IntegrationsPage.tsx:482). All `role="button"` have Enter/Space `onKeyDown` (sampled PASS) |
| 2.1.2 | No keyboard trap | **skip runtime** | Escape wired on Dialog/Drawer/Palette; focus trap not statically assessable — noted only |
| 2.4.1 | Bypass blocks | **PASS shells / LOW gap** | skip-link → `#main-content` (PublicShell.tsx:78/161), `#workspace-main` (WorkspaceShell.tsx:314/449), CSS `.skip-link:focus` reveals (index.css:258-272). Auth/Onboarding pages render without shell/skip link (AuthPages.tsx return at 271) |
| 2.4.2 | Page titled | **PASS** | `index.html` `<title>Tessera — Agentic…</title>` (outside scope, noted) |
| 2.4.3 | Focus order | **skip (impossible static)** | per brief |
| 2.4.4 | Link purpose | **PASS (sampled)** | nav/footer links carry visible labels; logo links name "Tessera" via lockup text; icon links `aria-label` (bell count included WorkspaceShell.tsx:420) |
| 2.4.6 | Headings | **PASS (sampled)** | one h1 per visible page (OnboardingPage step gates `step===n`); PublicExtras two h1s are separate route components; nav section `<p>` labels compensated by `aria-label` on `<nav>` |
| 2.4.7 | Focus visible (AA) | **FAIL (MED)** | CommandPalette search input `focus:outline-none` with **no** replacement indicator (CommandPalette.tsx:261); Orbit node `<g>` `focus:outline-none`, selection ring only on selected/onPath not focus (RelationshipOrbit.tsx:246) |
| 2.4.11 | Focus appearance (AA, 2.2) | **FAIL light theme** | global `:focus-visible` ring `#C69B73` 2px offset 2px (index.css:189): adjacent contrast 2.25:1 on ivory / 2.52:1 on white <3:1 FAIL; on aubergine dark 6.87:1 PASS. Input/Textarea/Select drop outline (`focus:outline-none`, ui/index.tsx:84) leaving 1px border change #C5B3A2→#4B303B = 5.79:1 color change (contrast-change exception OK) but 1px <2px area exception unmet |
| 2.5.3 | Label in name (AA) | **FAIL (HIGH, systematic)** | Field label text ≠ accessible name (name falls back to placeholder, e.g. ContactPage.tsx:93 label "Full name" vs placeholder "Clara Vance") ×156 |
| 3.3.1 | Error identification | **PASS page-level / FAIL field-level (MED)** | page errors via `<Alert tone="danger">` → `role="alert"` (ui/index.tsx:551) 25 usages PASS; field errors: zero `aria-invalid` / `aria-describedby` / `aria-errormessage` in pages+components; inline error `<p>` unannounced (CheckoutPage.tsx:700 promoError; ~27 inline error nodes sampled) |
| 3.3.2 | Labels or instructions | **FAIL (HIGH)** | same `Field` dangling-label defect ×156; wrapped checkboxes PASS (label wraps input + text); currency select correctly `htmlFor/id` (SubPages.tsx:542-546) |
| 3.3.3 | Error suggestion (AA) | **PASS (static note)** | native `required`/`minLength` present on sampled fields (ContactPage.tsx:93-101); runtime suggestions skipped |
| 3.3.4 | Error prevention (AA) | **PASS (sampled)** | terms checkbox on sign-up (AuthPages.tsx:434-441); checkout confirm flows present; full runtime skipped |
| 4.1.2 | Name role value | **FAIL (MED)** | unnamed switch IntroductionRoom.tsx:90 (`role="switch" aria-checked` no label); `role="progressbar"` without accessible name (ui/index.tsx:675, unused in pages); `<g role="button">` inside `role="img"` not exposed; all 11 tables' `<th>` lack `scope` (advisory, simple tables inferred by browsers) |
| 4.1.3 | Status messages (AA) | **PASS** | Toast region `aria-live="polite"` (ui/index.tsx:608) with dismiss labeled; `Alert` role alert/status dynamic; loading spinner text visible (not a live region — LOW note) |
| 2.2.2 / reduced motion | Pause & motion | **PASS** | `@media (prefers-reduced-motion: reduce)` exists (index.css:275 **and duplicated** :284) killing `animation/transition/scroll-behavior` globally; `animate-spin` loader covered; no rAF/Web-Animations found in scope |
| 1.4.10 | Reflow | skip runtime | responsive grids sampled OK; sticky headers noted only |

**Overall: 2 HIGH systematic fails (1.3.1/3.3.2/2.5.3 Field labels; 1.3.1 role=img interactive SVG), several MED, rest PASS/advisory.**

---

## 2. Contrast computations (WCAG relative luminance)

### 2.1 Required token pairs

| Pair | Foreground | Background | Ratio | AA normal 4.5 | AA large 3.0 | Verdict |
|------|-----------|-----------|-------|---------------|--------------|---------|
| ivory on aubergine | `#F7F1EA` | `#25161F` | **15.43:1** | pass | pass | **PASS** (sidebar/hero ivory text) |
| ink on ivory | `#211B1D` | `#F7F1EA` | **15.11:1** | pass | pass | **PASS** (primary light text) |
| champagne on aubergine dark | `#C69B73` | `#25161F` | **6.87:1** | pass | pass | **PASS**; darker aubergine variants also pass: void `#140B10` 7.68:1, footer `#1A0F15` 7.42:1, dark canvas `#170E13` 7.52:1, dark surface `#22141C` 7.04:1 |
| taupe | `#927C78` | ivory `#F7F1EA` | **3.48:1** | **FAIL** (<4.5) | pass (3.0) | **FAIL normal text** — retired token per DESIGN_SYSTEM.md ("muted on light uses #5C4B4F >7:1 rather than raw #927C78"); not found in src code. Also 3.91:1 on white FAIL normal; 4.43:1 on aubergine FAIL normal (barely) |

Reference: replacement `#5C4B4F` on ivory = 7.27:1 PASS; design-doc dark muted `#C9B6B0` on `#25161F` = 8.90:1 PASS, `#B09B95` = 6.57:1 PASS.

### 2.2 Sampled text classes vs design tokens (src/index.css `:root` light)

| Usage (file:line sampled) | fg | bg | Ratio | Verdict |
|---|---|---|---|---|
| `text-ink` body | `#211B1D` | ivory `#F7F1EA` | 15.11 | PASS |
| `text-ink-secondary` | `#433438` | ivory | 10.48 | PASS |
| `text-ink-muted` | `#614E53` | ivory / white / surface-muted `#F1E8DF` | 6.88 / 7.71 / 6.37 | PASS |
| `text-warm` `#8E623B` | ivory 4.73 PASS (borderline) / white 5.30 PASS | | | PASS |
| `text-accent` `#4B303B` | ivory 10.49 / white 11.76 | | PASS |
| `text-tone-danger` `#8A2937` | white 8.56 / ivory 7.63 | | PASS |
| `text-tone-ok` `#265C44` white 7.79 | warn `#865518` white 6.31 | | PASS |
| `text-tone-blind` `#5B3548` white 10.26 / ivory 9.14 | | PASS |
| accent-ink `#FBF7F2` on accent `#4B303B` 11.03 PASS; white `#FFFFFF` on danger `#8A2937` 8.56 PASS | | PASS |
| sidebar blush/85 links `#E4D0D2@.85` over `#25161F` ≈ `#C7B4B7` 8.77 PASS; blush/70 org name ≈`#AB989C` 6.35 PASS; blush/60 headings ≈`#98868A` 5.04 PASS | | PASS |
| footer `#1A0F15`: blush/85 tagline ≈`#C6B3B6` 9.37 PASS; links /80 ≈`#BCA9AC` 8.38 PASS; /65 5.87 PASS; /60 copyright 5.19 PASS; gold headings `#DDC09A` 10.76 PASS | | PASS |
| active nav gold `#DDC09A` on gold/16 blend ≈`#423133` 7.03 PASS | | PASS |
| dark mode `22141C`: ink-muted `#C2AFA9` 8.44 PASS, secondary `#DDD0C9` 11.77 PASS, danger `#EA9CA7` 8.28 PASS, ok `#88C6A7` 9.02 PASS, warn `#E6BC7B` 10.00 PASS, blind `#DBB7C8` 9.81 PASS | | PASS |
| **FAILS:** placeholder `ink-muted/75` over white ≈`#887A7E` **4.09:1 FAIL** (<4.5, text-sm); over ivory canvas ≈3.8:1 **FAIL**; dark placeholder over `#22141C` 5.27 PASS | | |
| focus ring `#C69B73` on ivory 2.25 FAIL / white 2.52 FAIL / aubergine 6.87 PASS (2.4.11) | | |
| border `line-strong` `#C5B3A2` white 2.03 FAIL / ivory 1.81 FAIL (1.4.11); `line` `#DFD2C5` white 1.48 FAIL (decorative hairlines, sampled) | | |
| disabled `opacity-50` text ≈3.29:1 — exempt (inactive component) noted | | |
| salon-gold `#DDC09A` on ivory 1.55 FAIL **but** only used on dark aubergine surfaces (PASS there) — no light-surface usage found | | |

---

## 3. Label gaps — file:line (severity low/med/high)

### HIGH
| file:line | gap |
|---|---|
| `src/components/ui/index.tsx:70-82` (`Field`) + **156 call sites** | label `htmlFor={useId()}` never assigned to the child input/select/textarea → **no programmatic association, no click-to-focus, SR reads placeholder instead of label**. Broken at e.g. WorkspaceHubsPage.tsx:318 (×29), OrgEnterpriseTabs.tsx:296 (×23), IntentionsPage.tsx:437 (×18), RelationshipsPage.tsx:431 (×15), ProfilePage.tsx:141 (×12), CheckoutPage.tsx:500 (×10), OrgWorkspacePage.tsx:469 (×9), AgentControlPage.tsx:393 (×8), OnboardingPage.tsx:91 (×8), ContactPage.tsx:93 (×6), AuthPages.tsx:361 (×5), SubPages.tsx:380 (×5), IntegrationsPage.tsx:379 (×3), PrivacyPage.tsx:215 (×3), IntroductionsPage.tsx:664 (×1), IntroductionRoom.tsx:117 (×1) |
| `src/components/signature/IntroductionRoom.tsx:90` | `role="switch" aria-checked` button **no aria-label/visible text** — unnamed toggle (fix: `aria-label="Share contact details"`) |
| `src/components/signature/RelationshipOrbit.tsx:160+234` | interactive `role="button" tabIndex={0}` nodes inside SVG `role="img"` — **whole map announced as one image; node buttons invisible to AT** |

### MED
| file:line | gap |
|---|---|
| `src/pages/app/ExtensionsPage.tsx:53` | search `<input placeholder="Search people…">` **no aria-label/label** |
| `src/pages/org/OrgWorkspacePage.tsx:634` | audit filter `<Input placeholder="Filter by action…">` no aria-label (sibling Select has one) |
| `src/pages/app/WorkspaceHubsPage.tsx:1006` | save-view `<Input placeholder="Save current view…">` no aria-label |
| `src/pages/app/IntegrationsPage.tsx:482` | `type="file" className="hidden"` — label text exists but control unfocusable → keyboard-inaccessible (2.1.1) |
| `src/pages/public/SubPages.tsx:632` | pricing table row labels are `<td>`; should be `<th scope="row">` (1.3.1) |
| `src/pages/app/IntroductionsPage.tsx:648-652` | 1–5 rating buttons: digit-only names OK but **selected state visual only, no `aria-pressed`** |
| `src/components/signature/IntroductionRoom.tsx:204-210` | same rating pattern, no `aria-pressed` |
| `src/pages/public/SubPages.tsx:524/533` | billing-cycle buttons Monthly/Annual **no `aria-pressed`** (state visual only) |
| `src/components/ui/index.tsx:661` | Chip remove button `aria-label="Remove"` generic — ambiguous with multiple chips (add item name) |
| `src/pages/org/CheckoutPage.tsx:700` | `promoError` inline `<p text-tone-danger>` **not announced** (no role=alert/aria-live, no aria-describedby on promo input) |
| ~27 inline error `<p>` nodes sampled (e.g. CheckoutPage.tsx:700, WorkspaceHubsPage error surfaces) | field errors lack `aria-invalid`/`aria-describedby` wiring; zero occurrences repo-wide in scope |
| `src/components/ui/index.tsx:675` | `role="progressbar"` **no accessible name** (`aria-label` missing; unused by pages today) |
| auth pages (AuthPages.tsx:253 return, OnboardingPage) | **no skip link** (2.4.1 LOW-MED) |
| ContactPage.tsx:93-101 etc. | common fields lack `autoComplete` (1.3.5 AA) — only AuthPages.tsx:364/375/386/499 have it |

### LOW
| file:line | gap |
|---|---|
| all 11 `<table>` (RelationshipsPage.tsx:355,704; OrgEnterpriseTabs.tsx:270,600,1383; IntegrationsPage.tsx:538; OrgWorkspacePage.tsx:394; PlatformOpsPage.tsx:281; SubPages.tsx:341,613; RelationshipOrbit.tsx:122) | `<th>` **without `scope`** — browsers infer column headers in these single-header-row tables, but `scope="col"` recommended (H63); row-header tables need `scope="row"` |
| `src/components/layout/PublicShell.tsx:75` skip-link offscreen `left:-9999px` until `:focus` — visible-on-focus OK; ensure target `#main-content` id stable (present :129) | advisory |
| `src/index.css:275 / :284` | `prefers-reduced-motion` block **duplicated** — harmless, dedupe optional |
| LoadingScreen spinner (App.tsx:56) | no `role="status"`/live region — LOW note (4.1.3) |
| Dialog/Drawer (ui/index.tsx:437-520) | no focus trap / focus move on open statically visible — runtime, skipped per brief; Escape handled PASS |

---

## 4. Reduced-motion media — EXISTS

`@media (prefers-reduced-motion: reduce)` present in `src/index.css:275` (and duplicated `:284`): forces `animation-duration 0.01ms !important`, `iteration-count 1`, `transition-duration 0.01ms`, `scroll-behavior auto` on `*, *::before, *::after`. Covers Tailwind `animate-spin`, `transition-colors/transform`, `scroll-behavior:smooth` (html). No JS-driven animations (rAF/Web Animations) found in scope. **PASS 2.2.2 / 2.3.1-reduce.** Note: `scroll-behavior: smooth` on html + `transition-transform duration-200` on orbit SVG are both neutralized by the media query.

---

## 5. Report-only confirmation

Per brief: **MANDATORY REPORT ONLY** — zero code changes made to `src/`. Trivially missing safe `aria-label` candidates identified above (switch IntroductionRoom.tsx:90, search inputs ExtensionsPage.tsx:53 / OrgWorkspacePage.tsx:634 / WorkspaceHubsPage.tsx:1006, Progress ui/index.tsx:675) are **not applied**; they are the highest-value safe fixes if the user later approves edits.
