# Dependency and Supply-Chain Assessment

**Date:** 2026-12-21  
**SBOM:** `docs/commercial-readiness/evidence/engineering/sbom.cdx.json` (CycloneDX, production dependency graph; `npm run sbom`).

## Current controls
- Lockfiles present (`package-lock.json`, `bun.lock`).
- `npm audit --audit-level=high` in CI, blocking (baseline run: 0 vulnerabilities).
- `npm run security:scan`: tracked-file secret scan (no `.env` tracked; public Firebase web config narrowly excluded).
- CI runs lint, unit tests, build on pushes/PRs.
- Conventional dependency override for esbuild; note `npm ls esbuild` reports tsx nested esbuild version mismatch with override (`esbuild@0.28.2 invalid ... ^0.25.0`), but lint/test/build pass. This should be reconciled with a clean `npm ci` and lockfile refresh before release; SBOM uses `--omit=dev` due this dev-dependency validation issue.

## Gaps
- No signed release artifacts/provenance attestation, container scan (no Docker deploy), or IaC security scan (Terraform for Cloudflare).
- No automated Dependabot/Renovate config verified; vulnerability SLAs/procedure not yet formalized in evidence.
- Third-party vendor security review (Paystack, WorkOS, Gemini/Google, Resend, Render, Firebase) and contractual data-processing terms pending legal review.
- Need periodic SBOM review and removal/upgrade policy for stale packages.
