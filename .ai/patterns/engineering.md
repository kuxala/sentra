# Engineering practices

- Inspect at least two nearby examples before establishing a new pattern.
- Prefer explicit types, discriminated states, named parameter objects, and structured errors.
- Avoid `any`, hidden global state, speculative abstractions, and comments that only restate code.
- Parameterize database queries. Select only required fields. Paginate unbounded collections.
- Parallelize independent I/O; preserve ordering where it is a business invariant.
- Design retryable operations for idempotency and deduplicate on stable upstream identity.
- Add dependencies only when maintenance and correctness benefits exceed their long-term cost.
- Logs must carry correlation identifiers and useful context without secrets or personal data.
