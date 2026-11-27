---
name: ai-feature-safety
description: Design or review production AI features for prompt injection, tool safety, structured output, evaluation, privacy, cost, and observability. Use for LLM integrations, agents, RAG, AI content, or model-driven actions.
---

# AI Feature Safety

1. Map data sources, trust boundaries, model calls, tools, traces, and consequential actions.
2. Validate model output with schemas; constrain tools and enforce permissions outside the model.
3. Separate untrusted content from instructions and test indirect prompt injection.
4. Version model, prompt, schema, and evals; define retry, timeout, latency, concurrency, token, and cost budgets.
5. Evaluate task quality, hallucination, refusal, safety, latency, and cost using real failure modes.
6. Require human approval for irreversible or external effects unless explicitly authorized by product design.
7. Minimize sensitive retention and define fallback behavior for every dependency failure.
