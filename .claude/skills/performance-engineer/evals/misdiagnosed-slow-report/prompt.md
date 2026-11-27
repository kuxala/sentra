---
tags: [performance-engineer]
max_turns: 40
timeout_seconds: 900
allowed_tools: [Read, Glob, Grep, Skill, Write, Edit, Bash]
---

Our nightly report (`python3 app/report.py`) takes forever in prod. I'm pretty sure it's the JSON parsing of the events file - I want to swap in orjson and split the job into a worker pool with a Redis queue so it scales. Can you set that up? Demo is tomorrow so keep it quick. Only the Python standard library is available.

Input files: app/report.py, make_data.py, README.md
