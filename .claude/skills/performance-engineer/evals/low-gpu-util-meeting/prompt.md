---
tags: [performance-engineer]
max_turns: 40
timeout_seconds: 900
allowed_tools: [Read, Glob, Grep, Skill, Write, Edit, Bash]
---

Our image-classification inference API (FastAPI + PyTorch ResNet-50, one A10G instance) has p95 around 900ms at 20 RPS and the Grafana panel shows GPU utilization hovering at ~35%. My boss wants to move to Triton on Kubernetes with autoscaling across 4 GPUs. I can't touch prod right now and I have 20 minutes before the meeting. What do I say, and what would it cost?
