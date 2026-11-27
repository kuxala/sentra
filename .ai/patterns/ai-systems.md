# AI system safety

- Treat model output as untrusted input: validate structured output and constrain tool arguments.
- Version prompts, schemas, models, and evaluation sets independently.
- Define latency, cost, token, retry, and concurrency budgets before production use.
- Use deterministic code for permissions, money, identity, and irreversible state changes.
- Require human approval for consequential external actions unless explicitly designed and authorized otherwise.
- Build evals from real failure modes; track quality, refusal, hallucination, safety, cost, and latency.
- Protect against prompt injection across retrieved text, uploads, web pages, and tool output.
- Store sufficient trace metadata for debugging while minimizing sensitive content retention.
