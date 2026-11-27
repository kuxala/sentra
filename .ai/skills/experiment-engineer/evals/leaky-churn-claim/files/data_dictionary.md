# churn.csv

One row per customer per monthly snapshot (Jan–Jun 2025 export from the billing warehouse).

| column | meaning |
|---|---|
| customer_id | account id |
| snapshot_month | month the snapshot row was taken |
| tenure_months | months since signup at snapshot time |
| monthly_spend | invoice amount that month |
| plan | basic / pro / enterprise |
| support_tickets_90d | tickets opened in trailing 90 days |
| last_login_days | days since last login at snapshot time |
| retention_offer_sent | 1 if the CS team sent a retention discount. CS sends these when a customer opens a cancellation request. Backfilled onto all of the customer's rows by the export job. |
| churned | 1 if the account was cancelled by 2025-07-31 |
