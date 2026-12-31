# Tessera — Product Hunt launch media pack

Prepared 2026-12-31 (Africa/Nairobi). The product screens are real captures of the Tessera synthetic demo workspace, produced from an isolated local snapshot of the production client. The East Africa proposal was approved during the capture session; the same record moves from **Awaiting mutual approval** to **Introduction active / Mutual consent verified** in the video.

## Deliverables

| File | What it is |
|---|---|
| [tessera-walkthrough-1080p.mp4](tessera-walkthrough-1080p.mp4) | 43.2 s, 1920×1080, 30 fps, H.264/AAC, 45.0 MB, end-to-end workflow walkthrough (East Africa distribution example) |
| [tessera-walkthrough-poster.png](tessera-walkthrough-poster.png) | 1920×1080 thumbnail/poster from the approved-room frame |
| [tessera-walkthrough-endcard.png](tessera-walkthrough-endcard.png) | 1920×1080 brand end-card frame |
| [gallery/01-private-discovery.png](gallery/01-private-discovery.png) | 2400×1500 — private discovery across seven lenses |
| [gallery/02-explainable-matches.png](gallery/02-explainable-matches.png) | 2400×1500 — explainable matches with the 91/100 East Africa match |
| [gallery/03-seven-signal-breakdown.png](gallery/03-seven-signal-breakdown.png) | 2400×1740 — seven-signal breakdown for the Managing Director record |
| [gallery/04-blind-mutual-consent.png](gallery/04-blind-mutual-consent.png) | 2400×1500 — blind, version-locked proposal with counterparty approved and requester pending |
| [gallery/05-room-opens.png](gallery/05-room-opens.png) | 2400×1500 — after Approve v1: Introduction active, Mutual consent verified, direct email hidden |
| [gallery/06-agent-control.png](gallery/06-agent-control.png) | 2400×1500 — supervised agents capped at Autonomy L3 |
| [tessera-walkthrough/](tessera-walkthrough/) | Editable HyperFrames project, including `STORYLINES.md`, `SPEC.md`, `REVIEW.md`, `CREDITS.md`, audio and source captures |

## Video contents

- **0.0–5.4 s** — Intentions: Elena's intention to find regional distribution partners across East Africa and the Middle East.
- **5.4–11.0 s** — Discover across seven lenses; external candidates stay anonymized.
- **11.0–15.6 s** — Explainable Matches: the East Africa match at 91/100.
- **15.6–21.8 s** — Seven-signal breakdown, panned from score to evidence freshness.
- **21.8–28.8 s** — Blind mutual approval: counterparty approved, requester pending; Approve v1 highlighted.
- **28.8–36.2 s** — After approval: same record shows Introduction active, Mutual consent verified, direct email hidden.
- **36.2–43.2 s** — Brand close: Tessera mark, the four verbs, tessera.aiazimara.com, two-day free trial.

Audio measured on the encoded MP4: integrated −16.7 LUFS, true peak −1.1 dBTP, 0 clipping, strongest moment at 31.486 s (aligned to the consent-verified highlight). Music: “Unpretentious Reveal (no drums)” by Drakensson, CC0 1.0, Freesound 529381. The sound was measured, not heard.

## Re-render

```powershell
$env:HYPERFRAMES_FFMPEG_PATH = 'C:\path\to\ffmpeg.exe'
$env:HYPERFRAMES_FFPROBE_PATH = 'C:\path\to\ffprobe.exe'
cd docs/launch/producthunt/tessera-walkthrough
npx --yes hyperframes check
npx --yes hyperframes render --quality delivery --fps 30 --output renders/tessera-walkthrough-1080p.mp4
```

The HyperFrames project pins CLI `0.10.84` in `package.json`.

## Product Hunt state (as reconciled at ~19:15 EAT, 2026-12-31)

Parallel edits changed the launch while this media was being made. I did not overwrite those updates.

- Launch `1393898` is **scheduled** for **2027-01-01 at 00:01 Pacific**.
- Filled in parallel: topics (Investing, SaaS, Venture Capital), categories (AI Coding Agents, CRM, AI Workflow Automation), maker Andrew Otema, Twitter handle `yngdon_ad`, bootstrapped / no VC funding / team size 1–10, investor answers, shoutout, and a YouTube video `https://youtu.be/3MMfm6AnaDA` (“Tessera launch”).
- **I added** four additional links: [How it works](https://tessera.aiazimara.com/how-it-works), [Security](https://tessera.aiazimara.com/security), [Pricing](https://tessera.aiazimara.com/pricing), [Integrations](https://tessera.aiazimara.com/integrations). All return HTTP 200.
- The live gallery had already become **8 images** (the original 1200×630 brand card + seven product shots) from the parallel edit. I uploaded and staged six further gallery assets, but did not attach them over that set because the screens overlap; they remain ready in the launch’s prepared assets.
- Still empty on the launch: interactive demo, promo text/code/expiry, MCP server URLs, pricing type, and first comment. The existing YouTube video is a different 16:9 upload; replacing it needs a public YouTube/Loom link for this new 43.2 s video.
- MCP reality check: Tessera exposes only an authenticated tool layer (`GET /api/v1/mcp/tools`, `POST /api/v1/mcp/execute`). There is no public MCP protocol endpoint, so listing those routes as an MCP server URL would be misleading.

## Suggested YouTube/Loom copy if this video is uploaded

**Title:** Tessera — from intention to mutual introduction | 43s product walkthrough

**Description:** Watch one real synthetic Tessera workspace example, from a standing intention to an opened introduction room. Discover across seven lenses, see the seven weighted signals behind a 91/100 match, follow a blind version-locked proposal through mutual approval, and see the room open only when every required participant agrees. Tessera by AI Azimara — https://tessera.aiazimara.com/ . Music: “Unpretentious Reveal (no drums)” by Drakensson, CC0 1.0 (Freesound 529381). Product screens are from the synthetic demo workspace.
