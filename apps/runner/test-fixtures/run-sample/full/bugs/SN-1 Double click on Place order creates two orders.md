---
id: SN-1
priority: high
qa-severity: high
status: open
area: Checkout
refs: CH-DBLS-IU, CH-DBLS-SC
---
# SN-1: Double click on Place order creates two orders

- **Defect:** Two orders exist after a double click while the request is pending (signature `duplicate-order-on-double-submit`)
- **Scenario:** CH-DBLS-IU, CH-DBLS-SC
- **Where:** src/routes/Cart.tsx (route-cart)
- **Note:** Expected: Exactly one order exists. Profiles: impatient-user r1 (cf076efa5f587812), slow-connection r1 (bdf64cd507375a0f). Fault evidence: POST /api/orders #1 delayed 2049 ms (expected injection).
- **Fix direction:** none recorded
- **Related:** fixture verification-app (seed seed-checkout-1, reset reset-vb-1)
- **Found:** chaos agent

Repro steps:
1. Open /cart
2. Double-click Place order while POST /api/orders is delayed 2000 ms
3. Open the order list

<!-- sentra:bug-note {"setupSteps":["Open the cart"],"faultEvidence":["POST /api/orders #1 delayed 2049 ms (expected injection)"],"fixture":{"fixtureId":"verification-app","stateSeed":"seed-checkout-1","resetId":"reset-vb-1"},"screenshotPaths":["CH/CH-DBLS-IU-step1.png"],"title":"Double click on Place order creates two orders","agent":"chaos","location":"src/routes/Cart.tsx (route-cart)","defectSignature":"duplicate-order-on-double-submit","expected":"Exactly one order exists","actual":"Two orders exist after a double click while the request is pending","reproSteps":["Open /cart","Double-click Place order while POST /api/orders is delayed 2000 ms","Open the order list"],"profiles":[{"id":"impatient-user","revision":1,"resolvedHash":"cf076efa5f587812"},{"id":"slow-connection","revision":1,"resolvedHash":"bdf64cd507375a0f"}]} -->
