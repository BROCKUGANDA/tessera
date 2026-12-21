# Privileged Access Policy

See `access_control_matrix.md` for the full role matrix. Key rules: platform_admin requires verified email and explicit DB role; platform routes are prefix+route gated; sandbox platform_admin is demo-isolated; database `platform_admin` bypass is wrapper-only (`SET ROLE` always reset); production runtime must use least-privilege `tessera_app`; support access must be purpose-bound, logged and approved (workflow gap SG-05); quarterly access review and immediate credential rotation on departure/incident required.
