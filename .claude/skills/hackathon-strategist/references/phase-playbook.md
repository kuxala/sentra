# Phase playbook

Fractions of total event time, so the same plan works for 12, 24, 36 or 48 hours. Convert to clock times for the team.

## What must be true, and when

| By | Must be true | If not |
|---|---|---|
| 5% | Criteria read aloud; one idea chosen; the one-sentence pitch written down | Pick the idea with the shortest path to a demo and stop debating |
| 15% | Riskiest technical unknown proven with a throwaway spike (the API responds, the model runs, the device connects) | Change the approach or the idea now - this is the last cheap moment |
| 40% | Ugly end-to-end path: real input in, real output on screen, however rough | Stop all side work; everyone joins the main path; fake the weakest step |
| 70% | Feature freeze. Only fixes, polish on the demo path, and seed data | Cut every unfinished feature; demo what works |
| 85% | Demo video recorded (even if a better take follows); pitch drafted; README and submission text written | Record whatever runs now; a rough video beats none |
| 95% | Submitted. Links opened from a logged-out browser | Submit the current state immediately, then improve if edits are allowed |
| 100% | Nothing. The last 5% is buffer for upload failures and form surprises | - |

Integration is the step that eats the schedule. Wire the pieces together with stubs at 15-25%, then replace stubs with real implementations, instead of building parts in isolation and joining them at the end.

## Choosing the idea against the criteria (Planning mode)

Score each candidate 1-5 per criterion, multiply by weight, and add three columns the rubric will not show:

| Column | Question |
|---|---|
| Demo-ability | Can a judge see it work in under 60 seconds? |
| Path to end-to-end | How many unknown technologies stand between now and the first working path? (0-1 good, 3+ fatal) |
| Fit | Does it clearly belong to the track or sponsor challenge it is entered in? |

Prefer the idea with the highest weighted score *among those with a short path*. A brilliant idea that cannot be demonstrated scores as a slide deck. Give each score a one-line rationale and what would raise it; a number with no reason is a guess.

Sponsor and track prizes: read their specific requirements. A track with fewer entrants and a concrete requirement the team already meets is often the better target than the grand prize.

## Roles

Assign named owners, even in a team of two:
- **Demo path owner**: keeps the end-to-end flow running at all times; nothing merges that breaks it.
- **Builder(s)**: one piece of the path each, with an agreed interface.
- **Story owner**: pitch, video, README, submission form, seed data. Starts at 50%, not at 90%. On a small team this is a part-time hat, but it has a name on it.

One person should not be the only one who can run the demo.

## Sleep and energy
For events over about 20 hours, schedule sleep in rotation during the middle of the build, not before the pitch. The presenter sleeps. Decisions made in the last hours without sleep are the ones that break demos.

## Scope heuristics
- One user, one core flow, one "wow" moment. A second flow is a second project.
- Prefer hosted and managed over self-built: auth, database, deploy, model serving.
- Hardcode configuration, seed data and anything a judge cannot distinguish from the real thing - and say so when asked.
- A feature that is 80% done at the freeze is 0% of the demo. Cut it or fake it; do not show a half-working screen.
