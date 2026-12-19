# Tessera Design System — The Private Salon

**Parent Company:** AI Azimara  
**Product:** Tessera  
**Status:** Implemented in `src/index.css`, `src/lib/theme.tsx`, `src/components/brand/`, `src/components/ui/`, and `src/components/signature/`.

---

## 1. Phase 2 Concept Direction Evaluation

| Criterion | Direction A: **Private Salon** (Selected) | Direction B: Network Atelier | Direction C: Institutional Intelligence |
|---|---|---|---|
| **Visual Grammar** | Deep aubergine/wine editorial canvas, warm ivory paper workbench, champagne accents, Playfair Display + Plus Jakarta Sans | Light architectural white/stone canvas, thin graph hairlines, muted slate accent | Heavy formal plum-only dark console, ultra-compact financial tables |
| **Brand Differentiation** | Highest — immediately distinct from every blue/purple AI SaaS template; honors the burgundy a16z editorial reference | Medium — risks feeling close to generic developer/design tools | High — distinguished, though visually heavy for long reading sessions |
| **Readability** | High — editorial depth on marketing; airy warm-ivory (and calibrated dark) workbench for daily operational work | Very high on light surfaces; weaker contrast hierarchy in dark mode | Moderate — sustained dense dark plum can fatigue users during matching review |
| **Enterprise Trust** | Strong — evokes a prestigious private members' salon backed by serious institutional infrastructure | Moderate — feels like a creative studio | Very strong — feels like a private bank |
| **Dashboard Usability** | Excellent — Linear/Affinity density paired with calm, warm, disciplined 1px borders | Excellent | Good, but tighter spacing crowds multi-signal match explanations |
| **Responsive Behavior** | Clean collapse from 248px aubergine sidebar to mobile drawer; editorial two-column stacks cleanly | Strong | Dense tables require excessive horizontal scrolling on small viewports |

**Decision:** Adopt **Direction A: Private Salon** with two coordinated visual environments sharing one token system:
1. **Environment A (Editorial Brand Experience):** Public website, auth screens, onboarding intro, invitations, and selected empty states. Deep aubergine `#25161F` / wine `#4B303B` canvas, warm ivory `#F7F1EA` typography, generous editorial whitespace, and bespoke art-directed photography.
2. **Environment B (Relationship Intelligence Workbench):** Authenticated `/app`, `/org`, and `/platform` routes. Calm warm-ivory default (`#F7F1EA` / `#FFFFFF` surfaces) anchored by a deep aubergine `#25161F` sidebar, plus a fully calibrated `.dark` mode (`#1A1016` / `#25161F` / `#2C1C26`).

---

## 2. Color System & Semantic Tokens

### Core Palette
- **Aubergine 950:** `#25161F` — Deepest brand canvas & sidebar
- **Aubergine 900:** `#34212D` — Elevated dark surface
- **Wine 800:** `#4B303B` — Primary brand surface & primary light-mode button
- **Plum 700:** `#674653` — Secondary brand surface / subtle hover
- **Rose 500:** `#A97878` — Restrained editorial highlights
- **Champagne 500:** `#C69B73` — Primary accent (10% budget)
- **Champagne 300:** `#DDC09A` — Light accent on dark surfaces
- **Ivory 100:** `#F7F1EA` — Primary light canvas & dark-mode primary text
- **Ivory 200:** `#EEE4DB` — Secondary light structural surface
- **Ink 950:** `#211B1D` — Primary text on light surfaces

### Contrast Refinements (WCAG 2.2 AA)
- Muted text on light `#F7F1EA` uses `#5C4B4F` (contrast > 7:1) rather than raw `#927C78`.
- Muted text on dark `#25161F` uses `#C9B6B0` (contrast > 7.5:1) and `#B09B95` (contrast > 5.5:1).
- Semantic states (Success `#2E6650` / `#78B89D`, Warning `#8B6025` / `#E0B26E`, Danger `#8E3B3E` / `#E08587`, Neutral `#59535A` / `#B4ADB6`) are **always** paired with explicit text labels—never hue alone.

---

## 3. Typography System (2 + 1 Rule)

- **Display Serif:** `Playfair Display` (400, 500, 600, italic 400) — reserved strictly for marketing heroes, section headings, major editorial statements, and invitation headers. Never repeated inside every dashboard card.
- **Interface & Body Sans:** `Plus Jakarta Sans` (400, 500, 600, 700) — all navigation, UI controls, prose, tables, and dialogs.
- **Monospace:** `IBM Plex Mono` (400, 500) — tabular numerals, audit hashes, consent IDs, and technical metadata.

| Role | Font | Size | Line Height | Tracking |
|---|---|---|---|---|
| Display XL | Playfair Display | `clamp(2.5rem, 4.4vw, 3.75rem)` | `1.06` | `-0.02em` |
| Display L | Playfair Display | `clamp(1.85rem, 3vw, 2.75rem)` | `1.12` | `-0.015em` |
| Display M | Playfair Display | `clamp(1.4rem, 2.1vw, 1.85rem)` | `1.2` | `-0.01em` |
| Heading 1 | Plus Jakarta Sans | `1.375rem` (22px) | `1.3` | `-0.015em` |
| Heading 2 | Plus Jakarta Sans | `1.0625rem` (17px) | `1.35` | `-0.01em` |
| Heading 3 | Plus Jakarta Sans | `0.9375rem` (15px) | `1.4` | `0` |
| Body Regular | Plus Jakarta Sans | `0.9375rem` (15px) | `1.6` | `0` |
| Body Compact | Plus Jakarta Sans | `0.8125rem` (13px) | `1.5` | `0` |
| Caption / Meta | Plus Jakarta Sans | `0.75rem` (12px) | `1.4` | `0.005em` |
| Technical Mono | IBM Plex Mono | `0.75rem` (12px) | `1.45` | `0` |

---

## 4. Logo & Visual Identity

- **Concept:** Two independent curved tessera halves separated by an organic S-shaped threshold—meeting only through mutual consent. Zero linked-chain clip art.
- **Variants (`TesseraMark.tsx`):** `lockup` (mark + wordmark), `icon` (compact favicon-safe mark), `monochrome`, `light`, `dark`.
- **Minimum Clear Space:** `0.5 × mark height` on all four sides. Minimum digital size: `16×16px` (`public/favicon.svg`).
- **Misuse Rules:** Never fuse the two halves into a solid circle (violates the mutual-consent gap), never apply neon/rainbow gradients, never rotate past `0°`, never add drop shadows behind the mark, never attach descriptor pills next to the wordmark in top bars.

---

## 5. Spatial System, Radii & Anti-Slop Discipline

- **Base Grid:** `4px` foundation. Single-elevation depth using subtle `1px` hairline borders—no nested "cards within cards".
- **Radii:** Inputs `8px`, Buttons `8px–10px`, Surfaces/Cards `12px–16px`, Editorial Panels `18px–20px`, Dialogs `16px`.
- **Zero-Pill Metadata:** Static metadata (tags, categories, dates, statuses, provenance) is rendered as clean, unboxed typography separated by `·` or `/`. Only interactive filter buttons/segmented controls receive framed active backgrounds.
- **Restraint Rules:** No thick left accent borders (`border-l-4`), no decorative pulsing dots, no code-comment headings (`// 01`), no fake versioned titles, no low-opacity ghost watermarks, and no color-only status indicators.

---

## 6. Motion & Accessibility

- **Library:** `motion/react` (compositor-only `transform` and `opacity`).
- **Budgets:** Micro-interactions `120–160ms`, panel/drawer transitions `180–240ms`, state transitions `280–360ms`, easing `[0.16, 1, 0.3, 1]`.
- **Accessibility:** Full `prefers-reduced-motion` support, semantic landmarks (`<header>`, `<nav>`, `<main>`, `<footer>`, `<dialog>`), visible `2px` champagne focus rings (`:focus-visible`), native `<button>` / `<a href>` / `<label>` elements, minimum `40px` touch targets (`44px` on mobile), and an accessible tabular alternative for the interactive Relationship Orbit graph.
