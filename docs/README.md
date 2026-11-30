# Documentation index — Celebration SaaS evolution

This folder holds the Phase 0 (audit + architecture) documentation for evolving the
single-tenant *Little Munchkins* birthday site into a multi-tenant celebration
website SaaS. **No application code has been changed in Phase 0.**

| Document | Purpose |
| --- | --- |
| [CURRENT_ARCHITECTURE.md](CURRENT_ARCHITECTURE.md) | What exists today: stack, files, request flow, data collections, auth, media, feature inventory, verified baseline. |
| [MULTITENANT_ARCHITECTURE.md](MULTITENANT_ARCHITECTURE.md) | Target architecture: tenant model, URL/slug resolution, renderer, roles/RBAC, themes, provisioning, billing, marketplace, partner module, custom domains. |
| [DATABASE_DESIGN.md](DATABASE_DESIGN.md) | Target Firestore schema (per collection), ownership, indexes, query patterns, migration mapping, retention/backup. |
| [SECURITY_REVIEW.md](SECURITY_REVIEW.md) | Findings with severity/evidence, child-data privacy risks, media exposure, authz gaps, and the controls required before launch. |
| [IMPLEMENTATION_ROADMAP.md](IMPLEMENTATION_ROADMAP.md) | Phased plan (Phase 1 → Phase 10), acceptance criteria, sequencing, effort, risks, infra cost. |
| [BACKWARD_COMPATIBILITY.md](BACKWARD_COMPATIBILITY.md) | How the current production site, URLs, APIs, cookies/localStorage and data stay working through the migration; rollback strategy. |
| [API_DOCUMENTATION.md](API_DOCUMENTATION.md) | Current API contract (baseline to preserve) + planned tenant/platform endpoints. |
| [DEPLOYMENT.md](DEPLOYMENT.md) | Environments, environment-variable inventory, release and migration runbooks, backup/restore, tenant provisioning, and the Hosting rewrites multi-tenancy needs. |
| [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md) | Phase checklist and current status. |
| [PAYMENTS_EMAIL_SETUP.md](PAYMENTS_EMAIL_SETUP.md) | Cashfree sandbox/live setup, Resend domain setup, webhook idempotency, auto-login, test commands and screenshots. |
| [CHANGELOG.md](CHANGELOG.md) | Change history of this documentation set. |

Source of truth for the runtime behaviour described here is the code itself
(`server.js`, `lib/*.js`, `public/js/*.js`), plus `README.md`/`DEPLOY.md`.
Where this documentation and the code disagree, the code wins and this
documentation must be corrected.
