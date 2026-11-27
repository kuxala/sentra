# nightly-report

`python3 app/report.py` reads `data/users.json` + `data/events.jsonl`, writes `out/report.csv`.
Runs from cron on a 2 vCPU box. Prod data is ~40x this sample. `python3 make_data.py` regenerates the sample.
