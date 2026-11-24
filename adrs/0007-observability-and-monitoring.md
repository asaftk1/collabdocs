# ADR 0007: Observability: JSON logs with a request ID, health and metrics endpoints, self-hosted Prometheus, Alertmanager and Grafana

- **Status:** accepted (Phase 1 baseline D5; Phase 2 monitoring P2-D4; Phase 3 request ID P3-C). Metrics added in Phases 2e, 4 and 5. In place today.
- **Date of the decision:** Phase 1 (D5, Item 3), Phase 2 (P2-D4, P2-S8), Phase 3 (P3-C, P3-S1). This record was written in Phase 6 (2026-11-24) from the decision log.
- **Source in the log (`architecture-decisions.md`):** D5, Item 3, P2-D4, P2-S8 M1, M2, M5, P3-C (with its as-built note from P3-S1); the metrics added by P2-E2 (WorkOS call histogram), P4-D4 4e and P4-D7b (conflict counter, pool wait) and P5-D4 (kind `unhandled`).

## Context
- **Real context:** the technical reason in the log; the architect had no prior familiarity with Prometheus, Alertmanager or Grafana.
- **Phase 1 (P1-FR4, P1-NFR3):** an operator must see the system state without reading raw logs, and the health signal must detect storage unavailability (a process-alive check would not). The Phase 1 worksheet excluded third-party monitoring, a metrics server and tracing.
- **Phase 2 (P2-FR4, P2-NFR3, P2-AC7):** an error spike of about 1% must be *detectable* within 5 minutes, across both replicas. Phase 1's lifetime per-replica counters reset on restart and nobody watched them.
- **Team size 1, B2C market (ADR 0002):** $0 licences, standard declarative rules rather than custom alerting code, and everything testable offline from a clean checkout.
- **Phase 3 (P3-FR2, P3-AC2, P3-AC4):** request correlation and structured logging handled once in the request lifecycle, without changing any prior test (the access line's key set is asserted by a Phase 1 test).

## Decision
- **Logs (D5, P3-C):** structured JSON to stdout, one access line per request with exactly seven keys (`ts, level, instance, method, path, status, durationMs`). A request ID is created once in `src/web/http/middleware/request-context.js` (an inbound `X-Request-Id` is reused only if it matches `^[A-Za-z0-9._-]{1,128}$`, otherwise a new UUID), returned in the `X-Request-Id` header on every response (C15), and written on the request's other log lines (`storage error`, `unhandled error`, `WorkOS unreachable`, ...) through a logger bound to the request. The access line itself does not carry it.
- **Health (D5):** `GET /healthz` runs `SELECT 1` with a timeout of about 1 s: 200, or 503 when storage is unreachable. It restarts nothing; it is for detection.
- **Metrics (D5, P2-D4):** the Phase 1 JSON `GET /metrics` is kept unchanged; `GET /metrics/prometheus` (internal network only, `prom-client` in `src/infrastructure/adapters/prometheus.js`) exposes `http_requests_total{method,route,status}`, `http_request_duration_seconds`, `app_errors_total{kind}`, `auth_logins_total{result}`, `auth_login_duration_seconds`, `workos_request_duration_seconds` (P2-E2), `realtime_pubsub_errors_total`, `ws_connections`, `db_pool_waiting` (P4-D7b) and `doc_save_conflicts_total{shared}` (P4-D4 4e). Since Phase 5 a failed effect after a committed write counts as `app_errors_total{kind="unhandled"}` (P5-D4).
- **Monitoring stack (P2-D4):** self-hosted Prometheus, Alertmanager and Grafana, three containers on the same Compose host. Prometheus scrapes `app1` and `app2` directly every 15 s (`monitoring/prometheus.yml`); the per-replica `/_replica/app1|app2` paths of Item 3 stay for tests.
- **Alert rules (`monitoring/rules.yml`, unit-tested with `promtool` in `monitoring/rules.test.yml`):** `HighErrorRate` (5xx ratio ≥ 0.01 over 1 minute, for 1 minute; "about 1%", P2-S8 M1), `ReplicaDown` (`up == 0`, no waiting period), `RealtimeFanoutDegraded` (ADR 0005).
- **Detectable means visible, not delivered (P2-S8 M2):** Alertmanager has one receiver with no integration; a firing alert is visible in Prometheus, the Alertmanager UI and API, and Grafana. Nobody is paged. Grafana is read-only and provisioned from files; the three UIs are bound to 127.0.0.1 only (P2-S8 M5).

## Alternatives Considered
Final (D5, approved in Phase 1; P3-C, confirmed 2026-11-17):
- **Third-party monitoring, a metrics server, tracing** in Phase 1. Excluded by the Phase 1 worksheet; deferred to Phase 2.
- **The request ID and the user id on the access line, changing one Phase 1 assertion** (P3-C 3-i). Advantages: one line answers which request, which user, what status, how long. Disadvantages: changes a Phase 1 test (P3-AC4); a new log-format contract; an internal user id on every line.
- **A second log line per request carrying the ID** (P3-C 3-iii). Rejected: doubles log volume; a workaround.

Confirmed by the architect on 2026-11-24 (P2-D4, P2-S8 M1, M2, M5):
- **Build basic** (JSON logs and `/metrics`, read by hand). $0 and no new containers, but lifetime per-replica counters and no watcher: P2-NFR3 is met only if someone happens to look.
- **Build basic, extended** (sliding-window counters and a custom watcher container, detection about 75 s). One container and $0, but custom alerting code to own and test, and no history or dashboards.
- **Sentry.** The best stack traces and grouping. But errors only, with no request denominator, so it cannot evaluate "≥ 1%"; the free 5,000 events/month are used up in about 21 minutes at 1% of 400 req/s; not offline-testable.
- **Datadog** (about $180-360/year for one host). Full metrics, monitors and APM, but an account and an API key, not offline-testable, lock-in, and cost per host at 10x.
- **For the threshold (M1):** `0.0099`, or `5xx >= 0.01 × total`. The first changes the approved rule; the second is still floating point.
- **For notification (M2):** email through SMTP (credentials in `.env`), or a chat webhook (an external account, not offline-testable).
- **For the UI ports (M5):** publish on all interfaces (reachable by anyone on the network), or no host ports (the operator would need `docker exec`).

Item 3 (per-replica metrics through `/_replica` paths) has no alternatives recorded in the log.

## Consequences
Final (D5 Tradeoff, approved in Phase 1; P3-C Tradeoff, confirmed 2026-11-17):
- **The Phase 1 JSON `/metrics` stays coarse:** per replica, overall p95, count and error count only; the breakdowns live in Prometheus.
- **Weak correlation during an incident:** the access line has no request ID, so it is matched to the request's error lines only by `instance`, timestamp and path.
- **No "who did this" in the logs:** the user id is not logged.
- **The inbound request ID is not trustworthy:** nginx passes a client's `X-Request-Id` through, so a client can choose the ID in our logs; the pattern prevents log injection, not spoofing (P3-C as built).

Confirmed by the architect on 2026-11-24 (P2-D4, Item 3, P2-S8 M1, M2, M5):
- **No error grouping or stack traces;** error details stay in the JSON logs.
- **Monitoring does not survive host loss:** it runs on the host it watches, so a host outage raises no alert.
- **nginx-generated 502/504 are not counted** in the app metrics; `ReplicaDown` covers them only in part.
- **Nobody is notified:** an alert is seen only when someone opens a UI (M2); remote viewing needs an SSH tunnel (M5).
- **An error rate of exactly 1.000% may not alert** (M1).
- **Item 3's cost (summing the replicas by hand) ended with Prometheus;** its trigger already fired (P2-D4).

**Revisit when** (final, P3-C): the logs are collected into a search tool; a later phase opens the log format or needs to know who made each request; or a real incident shows an access line could not be matched to its error.

**Revisit when**, confirmed by the architect on 2026-11-24 (D5, P2-D4, P2-S8 M1, M2, M5):
- there is more than one host (monitoring must move off the app host, or behind authentication);
- a support case needs stack traces (add Sentry for errors only);
- the market moves to B2B, or someone other than the developer operates the service (paging, on-call, a notification channel);
- the alert threshold becomes a contractual number (an SLO with a precise boundary).
