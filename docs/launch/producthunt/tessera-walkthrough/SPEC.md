# SPEC — Tessera end-to-end product walkthrough

GOAL: A viewer understands that Tessera turns a private intention into a high-fit introduction where nobody is exposed until every required participant approves — and wants to try it.

OUTPUT: HyperFrames, 1920×1080, 30 fps, 43.2 s. Music bed: Unpretentious Reveal (no drums), Drakensson, CC0; source start 14.3 s; film peak around 31.49 s.

TIME: 1296 frames. Scene cuts at 5.4, 11.0, 15.6, 21.8, 28.8, 36.2 s.

LOOK:
- Ground: Tessera wine #25161F. Ink: cream #F7F1EA. Accent: bronze #C69B73 only on eyebrows, rule and highlights. Muted body #CBB7A8.
- Display: Playfair Display 500, 56 px, line-height 1.06, letter-spacing -0.015 em. Body: Inter 400, 26 px, line-height 1.35. Eyebrow: Inter 700, 18 px, tracking 0.16 em.
- Medium: actual product UI captures, full-bleed at 1920 px width, camera-framed with real UI text still visible. Caption band: solid wine, 180 px high, 1 px bronze rule at top, caption text starting at x=192 (inside title-safe width 1536).
- Light/depth: no glow, no glass. UI appears at native clarity with the app's own warm ivory ground; band and end card use flat wine.

OBJECTS:
- Screens: intentions.png, discover.png, matches.png, match-detail.png, consent.png, room-open.png, agent-control.png (gallery only), og-image.png (gallery only).
- Music and SFX: assets/audio/unpretentious-reveal-no-drums.mp3; .media/audio/sfx/sfx_001.mp3 (quiet click), sfx_002.mp3 (quick pop).
- End card: real Tessera mark from public/favicon.svg; Playfair wordmark; bronze rule; the four public verbs; URL; two-day free trial line.

MOTION:
- Entrances come from `expo.out` / `power4.out`; camera moves use `power1/power2.inOut`; no looping/breathing.
- Text lands and holds dead still. Screens carry the continuous motion.
- Each scene has one hero camera move: pull-out on intentions; push-in on discover and matches; vertical pan on seven signals; push onto the approval panel; push onto the verified consent block; brand build on end card.

SHOTS:
1. 0.0–5.4 — Intentions. UI pulls out from 1.06× to 1.0; caption "Start with what you're looking for." / "Elena needs a distribution partner across East Africa and the Middle East." Sound: bed enters quiet.
2. 5.4–11.0 — Discover. UI pushes 1.0→1.045; caption "Discover across seven lenses." / "External candidates stay anonymized until mutual approval." Sound: strong bed onset.
3. 11.0–15.6 — Explainable Matches. Push toward the second, 91/100 Managing Director record; caption "Every match shows its work." / "Seven weighted signals, with provenance and freshness."
4. 15.6–21.8 — Seven-signal drawer. Pan from score 91/100 down through the seven weighted signals; caption "See every signal behind the score." / "Weighted. Sourced. Explained in plain language."
5. 21.8–28.8 — Consent. Push toward the blind East Africa proposal, counterparty approved, requester pending; caption "Both sides approve — independently." / "Version-locked proposals. Identity sealed until reveal."
6. 28.8–36.2 — Opened room. The post-approval East Africa room; caption "Everyone agrees. Then the room opens." / "Atomic reveal. Direct contact stays private until separately shared." Sound: soft click on cut; quiet pop at the verified-consent highlight aligned with the bed peak at film 31.49 s.
7. 36.2–43.2 — End card. Bronze rule, mark and wordmark land; tagline, four verbs, tessera.aiazimara.com, "Start your two-day free trial"; hold at least 2 s after the last arrival.

BANNED: dark blobs/neon/glow; glass cards; three-card layout; stock footage; invented UI; fake cursors or click rings; titles that move after landing; the same fade+slide for every beat. The caption band and wine/cream serif look come from Tessera's own brand (OG image and public site), not a generic paper template.

QA:
- Snapshot at 0.2, 1.2, 4.8, 5.8, 9.0, 11.2, 14.2, 16.2, 19.5, 21.0, 22.5, 26.8, 28.4, 29.6, 31.6, 34.5, 36.6, 40.5, 42.6 s.
- Verify: all captions within band, no clipping, UI key elements visible, approval/pending vs active state clear, no title drift, text legible at 360 px contact sheet.
- Render and measure audio; write REVIEW.md with what was measured vs heard and the weak shot.
