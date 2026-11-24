# ADR 0002: One Docker Compose host, two stateless replicas behind nginx, sized for a B2C target

- **Status:** accepted (Phase 1; the market and availability target from Phase 2, the SLA figures updated in 2e). In place today.
- **Date of the decision:** Phase 1 (D1, D3, D4, Items 2 and 4); Phase 2 (P2-D1, P2-D5); 2e (P2-E5). This record was written in Phase 6 (2026-11-24) from the decision log.
- **Source in the log (`architecture-decisions.md`):** D1, D3 (compute side and recovery; the data volume is ADR 0003), D4, Item 2, Item 4, P2-D1, P2-D5, P2-E5; one line from P2-S6 (sessions excluded from backups).

## Context
- **Phase 1 target environment (as recorded in the Phase 1 Context of the log):** a single machine running Docker Compose, with no cloud VM and no cloud provisioning.
- **Requirements behind the choice:**
  - P1-FR1: deployable to a clean machine; P1-NFR5: from a fresh clone to a running stack in under 10 minutes.
  - P1-FR2: state survives recreation of the runtime.
  - P1-NFR3: recovery from a failure in under 60 s, confirmed by the architect as *service* recovery (another instance keeps serving), not capacity recovery.
  - P1-NFR4: a credible path to 10x.
  - Quality ranking in Phase 1: Resilience above Maintainability.
- **Load at MVP:** 400 peak writes/s fits one Node process, so a second replica is not needed for load; it is justified by resilience and by showing that the app tier is stateless (D1).
- **Phase 2 added the business frame:** the worksheet asked for a market hypothesis and a combined SLA. The market chosen was B2C (individuals, freemium; P2-D1), whose target of about 99.5% is the only one the approved single-host architecture meets. The SLA is computed with the worksheet's baselines, not measured (P2-D5).

## Decision
- **Compute:** Docker containers on one host, run by one `docker-compose.yml`: two stateless app replicas (`app1`, `app2`, same image), self-run nginx 1.27 in front of them, and Postgres on the same host (D1, D3).
- **Failure detection:** passive checks only in nginx (open-source nginx has no active checks): `max_fails=1 fail_timeout=10s`, `proxy_next_upstream error timeout`, `proxy_connect_timeout 1s` (`nginx/nginx.conf`); a Docker healthcheck per replica for visibility and start-up order (Item 2). `restart: unless-stopped` brings a crashed container back (about 1 s measured); a manually stopped one stays down.
- **Recovery paths (D3):** a crashed replica restarts automatically; a hung one is routed around and restarted by an operator; host loss means a manual restore from `pg_dump` onto a new host, which does not meet 60 s.
- **Backups (Item 4):** a `backup` Compose service runs `pg_dump` every hour into a bind-mounted `BACKUP_DIR`, keeping the 24 newest hourly and the 7 newest daily dumps. Copying dumps off the host is a manual operator step. Since 2d the `sessions` rows are excluded (`--exclude-table-data=sessions`), so a restore logs everyone out (P2-S6).
- **Reproducibility (D4):** a Dockerfile, the Compose file and a README from `git clone` to a working stack.
- **Market and availability target (P2-D1, P2-D5, P2-E5):** B2C. Combined availability = App × DB × WorkOS (× Redis under the strict reading): **99.75%** with Redis as a soft dependency, **99.65%** strict, both above the B2C target of 99.5% (43.8 h/year); checked by `tests/docs/sla.test.js`.

## Alternatives Considered
Final (D1, D3, D4; approved in Phase 1):
- **Single container with a restart policy.** Advantages: simplest to run and debug. Disadvantages: one instance; no proof that the app tier is stateless, so the 10x claim is not credible. Rejected.
- **VM plus systemd.** Disadvantages: not reproducible without more tooling (P1-FR1). Rejected.
- **Cloud ECS or Kubernetes with a managed load balancer.** Advantages: real high availability. Disadvantages: over-sized, and excluded by the target environment. Rejected.
- **Terraform / Pulumi / CDK; Ansible / Chef / Puppet; shell scripts plus README** (for reproducibility). Disadvantages: cloud provisioning is excluded; heavier than needed for one host; drift-prone. Rejected.
- **A managed database; a bind mount; a streaming replica with automatic failover** (for state placement). Disadvantages: cost and provider dependency, excluded by the target environment; fragile host paths and permissions; beyond Phase 1. Rejected.

Confirmed by the architect on 2026-11-24 (P2-D1, P2-D5, P2-E5):
- **B2B SMB teams** ($8-15/seat/month). Advantages: real revenue per seat; fits Phase 4 sharing. Disadvantages: the ~99.9% target is missed by this architecture (App × DB = 99.85%), and closing it needs a second host and HA Postgres, a re-architecture; SSO and SOC 2 are asked for early. One of the three planning perspectives preferred it.
- **B2G.** Advantages: large contracts. Disadvantages: 6-18 month sales cycles, FedRAMP-type audits, on-prem or data residency, a ~99.95%+ target. Not credible for one developer.
- **Quoting only the soft SLA figure; counting Socket.IO as its own factor; counting WorkOS as 1.0.** Rejected: the soft figure holds only while the degraded-Redis test passes; Socket.IO runs in the app process, so a separate factor counts the same failure twice; WorkOS at 1.0 would hide that new logins fail during its outage.

## Consequences
Final (D1, D3 Tradeoff; approved in Phase 1):
- **Single points of failure accepted:** the host, nginx and Postgres. Losing the host stops the service; recovery is manual and does not meet 60 s.
- **Data loss window:** up to the last hourly dump, and everything if the dumps were never copied off the host.
- **Operational surface:** two replicas and a proxy add parts to run and debug, for protection against one failure class (a crashing or hung replica).

Confirmed by the architect on 2026-11-24 (D4, Items 2 and 4, P2-D1, P2-D5, P2-E5, P2-S6):
- No machine provisioning and no staging/production separation (D4).
- Up to one hour of data can be lost (Item 4).
- A hung or manually stopped replica stays down until an operator restarts it: nginx only routes around it, and Docker restarts a container only when its process exits (Item 2).
- Enterprise identity and compliance (SSO, SCIM, audit trails, SOC 2) and revenue per user are given up; every Phase 2 component is pushed toward $0 licences (P2-D1).
- The architecture meets only the B2C target; B2B and B2G are missed (P2-D5).
- WorkOS adds about 8.8 h/year of modelled downtime, during which new logins fail; existing sessions keep working because our own session authorizes requests (P2-E5).
- Every restore logs everyone out, because the `sessions` rows are not in the dumps; the reason is that a stolen dump must not keep sessions alive (P2-S6).

**Revisit when**, confirmed by the architect on 2026-11-24 (D1, D3, D4, Items 2 and 4, P2-D1, P2-D5, P2-E5):
- the market or SLA moves above 99.5%: paying teams, or a customer asks for SSO, an audit, or a higher SLA (reopens the market, the SLA and this deployment shape);
- load or RPO outgrow one host and hourly dumps: measured load exceeds what two replicas on one host serve, data loss since the last hourly dump is unacceptable, or off-host copying is automated;
- more than one person deploys, or a second environment or host is needed (CI, a registry, infrastructure as code);
- automatic restart of hung or manually stopped replicas becomes a requirement (D1, Item 2);
- the SLA inputs change: any component moves outside the app process, the degraded-Redis test fails (then only the strict 99.65% may be quoted), WorkOS publishes an SLA below 99.9%, or measured availability (or measured login failures caused by WorkOS) falls below the computed figure (P2-D5, P2-E5).
