---
id: SN-2
priority: medium
qa-severity: medium
status: open
area: Catalog
refs: VS-CATP-ML
---
# SN-2: Catalog grid overflows a phone viewport

- **Defect:** Grid is 24 px wider than the viewport (signature `overflow:/catalog:390:.grid`)
- **Scenario:** VS-CATP-ML
- **Where:** src/routes/Catalog.tsx (route-catalog)
- **Note:** Expected: No horizontal overflow at 390 px. Profiles: mobile-layout r1 (5ca746e87b4b48c3).
- **Fix direction:** none recorded
- **Related:** none
- **Found:** visual agent

Repro steps:
1. Open /catalog at 390x844
2. Measure document scrollWidth

<!-- sentra:bug-note {"setupSteps":["Open the cart"],"faultEvidence":[],"fixture":null,"screenshotPaths":["VS/VS-CATP-ML-step1.png"],"title":"Catalog grid overflows a phone viewport","agent":"visual","location":"src/routes/Catalog.tsx (route-catalog)","defectSignature":"overflow:/catalog:390:.grid","expected":"No horizontal overflow at 390 px","actual":"Grid is 24 px wider than the viewport","reproSteps":["Open /catalog at 390x844","Measure document scrollWidth"],"profiles":[{"id":"mobile-layout","revision":1,"resolvedHash":"5ca746e87b4b48c3"}]} -->
