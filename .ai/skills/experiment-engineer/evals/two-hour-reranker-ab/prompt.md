---
tags: [experiment-engineer]
max_turns: 40
timeout_seconds: 900
allowed_tools: [Read, Glob, Grep, Skill, Write, Edit, Bash]
---

I have 2 hours before our planning meeting. I want to know if swapping our RAG reranker (currently a small cross-encoder) for a newer bigger one actually improves answer quality in our support bot. I have 60 questions with reference answers that our support lead wrote. Right now my 'eval' is me eyeballing 10 answers and the new one looks better. Design the quickest experiment I can actually trust and tell me exactly what to run and how to read the result. LLM is gpt-4o-mini via API, retrieval is pgvector top-20 then rerank to top-5.
