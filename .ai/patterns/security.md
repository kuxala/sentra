# Security, authorization, and tenancy

- Authentication proves identity; authorization proves the requested action is allowed.
- Scope every read and write by tenant/account at the data boundary. Never trust a client-supplied tenant alone.
- Treat permissions as an explicit contract: action, resource, scope, and exceptional grants.
- Test denied, revoked, cross-tenant, stale-session, and privilege-change paths.
- Keep secrets server-side, redact logs, validate redirects, and use least-privilege credentials.
- Rate-limit sensitive and expensive operations. Verify webhooks cryptographically and replay-safely.
- Service/admin credentials bypassing row policies must never reach a browser or untrusted worker.
