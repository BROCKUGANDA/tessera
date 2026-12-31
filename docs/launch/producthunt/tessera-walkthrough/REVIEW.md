# REVIEW — Tessera end-to-end walkthrough

## Creative calls

- Built **A — The East Africa introduction** from `STORYLINES.md`: one real synthetic workspace example, followed from intention → discovery → explainable match → seven-signal detail → blind approval → opened room.
- Used the actual product captures, not drawn replicas. The approval was exercised in the isolated local demo: clicking **Approve v1** on the pending East Africa proposal changed the same record to `Introduction active`, `Mutual consent verified`, with direct email hidden and the room opened.
- Used Tessera's own brand system: wine `#25161F`, cream `#F7F1EA`, bronze `#C69B73`, Playfair Display and Inter. The 180 px caption band and the OG-style end card are deliberate brand-led choices, not a generic paper/serif template.
- Did not build B (sealed-envelope typographic film) or C (reverse-order reveal); both are described in `STORYLINES.md`.

## Measured / looked at

- `npx hyperframes check --json`: **PASS** — lint 0 errors/0 warnings, runtime 0/0, layout 0/0, contrast 18/18, craft 0/0.
- Render: **43.2 s**, 1920×1080, 30 fps, H.264 (yuv420p) + AAC stereo 48 kHz, **45.0 MB**, 8.74 Mbps. Render command: `npx hyperframes render --quality delivery --fps 30 --output renders/tessera-walkthrough-1080p.mp4`.
- Audio measured on the encoded MP4 with `npx hyperframes audio --json`: integrated **−16.7 LUFS**, short-term max **−14.2 LUFS**, true peak **−1.1 dBTP**, sample peak **−1.1 dBFS**, **0 clipping**, no silence. Loudest/steepest moment is **31.486 s**, aligned to the consent-verified outline at scene-local 2.68 s (global 31.48 s) and its quiet pop. The approval cut carries a soft click at 28.85 s.
- Looked at: `review-beats.jpg`, `review-phone.jpg`, and full-resolution frames at 0.3, 2.7, 13.3, 18.7, 21.4, 25.3, 31.6, 32.5, 35.8, 39.7, 42.95 s; also decoded frames from the final MP4 at 13.3, 32.5 and 39.7 s.
- Nobody heard the audio. It was measured only. The music is not a bespoke score; it is a CC0 track selected on measured envelope and title/description fit.

## Weakest shot / next time

- The seven-signal scene pans down a tall capture; the drawer's top title scrolls away before the final signals arrive. With more time I would recapture the drawer in two viewport positions and pin the drawer title while the signal rows change. The content remains readable and the score 91/100 and all seven rows are visible across the beat.
- The gold score outline in the matching scene is intentionally loose around `91 / high confidence`; it reads as a focus marker, not a precise component border.

## Warnings kept on purpose

None. The first check pass had four `text_below_floor` craft warnings (18 px eyebrows, 26 px sublines, 22 px end verbs, 27 px CTA). I raised eyebrows to 28 px, sublines to 28 px, the four verbs to 28 px on two lines, and the CTA to 29 px; the re-check is clean.

## Sound credit

- Music: **“Unpretentious Reveal (no drums)” by Drakensson**, CC0 1.0, Freesound sound 529381, preview downloaded via Openverse. Source: https://freesound.org/people/Drakensson/sounds/529381
- SFX: HyperFrames bundled library — `Quick pop` (`sfx_002`) and `Quiet short click` (`sfx_001`).

## Delivery note

- The HyperFrames desktop app can keep this editable: `npx hyperframes open`.
- The final MP4 is at `renders/tessera-walkthrough-1080p.mp4` and copied to `docs/launch/producthunt/tessera-walkthrough-1080p.mp4`.
- The poster/thumbnail is `docs/launch/producthunt/tessera-walkthrough-poster.png`.
- The six gallery PNGs are in `docs/launch/producthunt/gallery/` and were uploaded and staged as ready Product Hunt gallery assets on launch 1393898. The displayed gallery was changed in parallel by another editor to seven product images plus the original; those staged assets were deliberately not appended on top to avoid duplicate screens.
