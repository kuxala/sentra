# Project facts template

Record these once in the project's `.ai/PROJECT.md` (or a QA notes file it links to) so every run starts from verified facts instead of rediscovery. Keep secrets out: reference where credentials are defined rather than pasting them.

## Services

| Service | Port | Health check | Start command |
|---|---|---|---|
| <frontend> | <port> | <URL returning 200> | <command> |
| <admin frontend> | <port> | <URL> | <command> |
| <API> | <port> | <URL> | <command> |

## Data and tenants

- Which environment variable selects the database, and which database local runs use.
- Which tenant, locale, or platform each local host boots as, and how to switch it (file and setting) and restore it.
- Which tenants have seeded data for which roles.

## Seed accounts

| Role | Identifier | Credentials defined in | Tenants |
|---|---|---|---|
| <admin> | <seed identifier> | <seed file path> | <all or list> |
| <standard user> | <seed identifier> | <seed file path> | <list> |

Note roles that are not seeded in some tenants, and any manually created local-only accounts.

## Reference flows

For each important flow: role, start URL, ordered route path or steps, prerequisites (data another role must create first), and whether it has been verified end to end by driving. Exact in-page labels and element references are discovered at runtime by snapshot, so record routes and intent, not selectors.

Mark one fully verified flow as the gold standard for new runs to imitate.

## Known gates

Time or stage gates, feature flags, and captcha-protected flows that make a correct app look broken under automation.
