# Architecture boundaries

Use the smallest boundary set that makes responsibilities explicit:

`UI -> client data layer -> HTTP/command boundary -> controller/handler -> service/use case -> repository/gateway -> storage/external system`

- UI renders state and emits user intent; it does not own persistence rules.
- Client data code centralizes request contracts, caching, retries, and invalidation.
- Controllers parse input, establish identity, and map domain outcomes to transport responses.
- Services own business invariants, authorization orchestration, and transaction boundaries.
- Repositories own data access only and return intentional shapes.
- Gateways isolate third-party APIs and normalize their errors.

Do not create a layer with no distinct responsibility. Keep atomic work that always changes together cohesive. Document exceptions with a short ADR.

For the `fullstack-saas` profile, the concrete file layout, naming, and examples are in `.ai/architecture/`. Follow that folder instead of inventing a parallel structure.
