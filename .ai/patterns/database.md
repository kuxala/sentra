# Database and migration safety

- Migrations are forward-only, reviewable production programs.
- Before adding constraints, enums, required columns, or uniqueness, inspect populated legacy data.
- Use expand/backfill/verify/contract for changes that cannot be safely atomic.
- Backfills belong in deployable migrations or explicit runbooks; seeds are not production migrations.
- Test fresh install and upgrade from representative populated data.
- Define identity and idempotence from stable source keys, not convenient duplicate-prone labels.
- Never reset, truncate, drop broad schemas, or guess lossy mappings to resolve drift.
- For destructive repair: count, back up, show exact targets/SQL, obtain authority, execute narrowly, verify, and retain recovery artifacts until replay succeeds.
