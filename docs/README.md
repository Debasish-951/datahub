# Documentation Index — Nexus-IoT / DataHub

Start here to navigate the platform's architecture, features, security, operations, and audits.

## Quick Links for New Developers
1. **Project Overview & Setup:** [Root README](../README.md) · [Contributing & Developer Guide](../CONTRIBUTING.md)
2. **Solution Architecture:** [01-solution-architecture.md](architecture/01-solution-architecture.md) · [technical-specification.md](architecture/technical-specification.md) · [technical-reference.md](architecture/technical-reference.md)
3. **API & Data Model:** [api/](api/) · [data/](data/) · [OpenAPI spec](../packages/api-spec/openapi.yaml)
4. **Deployment & Operations:** [vm-deployment-checklist.md](operations/vm-deployment-checklist.md) · [backup-restore.md](operations/backup-restore.md) · [timescaledb-setup.md](operations/timescaledb-setup.md) · [SECURITY_BASELINE.md](operations/SECURITY_BASELINE.md)

---

## Folder Map

| Folder | Contents |
|---|---|
| [`overview/`](overview/) | Project goals, scope, personas, high-level overview |
| [`architecture/`](architecture/) | Solution design, technical specification, and per-route / per-table reference |
| [`adr/`](adr/) | Architecture Decision Records (Express 5, Drizzle, OpenAPI codegen, WebSocket, monorepo) |
| [`api/`](api/) | REST API reference and integration guides |
| [`data/`](data/) | Data model, schemas, telemetry lifecycle |
| [`features/`](features/) | Per-module feature documentation (assets, ingest, alarms, twins, visualization, AI, data management) |
| [`operations/`](operations/) | VM deployment, backup/restore, database migrations, TimescaleDB setup, observability, runbook |
| [`security/`](security/) | Security architecture, auth design, threat considerations |
| [`governance/`](governance/) | Documentation governance, documentation status, modernization strategy |
| [`audits/`](audits/) | QA & security audits ([`qa-2026-12/`](audits/qa-2026-12/), [`review/`](audits/review/), and [`prompts/`](audits/prompts/)) |
