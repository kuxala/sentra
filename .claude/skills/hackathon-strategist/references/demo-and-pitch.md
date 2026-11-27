# Demo, video, pitch and submission

## Demo reliability ladder
Prepare from the bottom up, so there is always something to show. Decide in advance who calls the switch.

1. **Recorded video** of the full golden path working. Record it the moment the path first works, and again after polish.
2. **Local run with cached responses**: stored model or API outputs keyed by the demo inputs, used when the live call fails or is slow.
3. **Local run, live calls**, on the presenter's own machine, with seed data loaded and accounts already logged in.
4. **Deployed URL**: only if judges need to open it themselves or the rules require it.

Before presenting: charger connected, notifications off, tabs pre-opened in order, font size raised, API keys and quota checked, a second machine able to run it, phone hotspot ready, the exact inputs rehearsed. Do not type free-form input live.

## Demo script (golden path)
Write it as five lines or fewer, each one a visible action and a visible result. Remove every step where nothing changes on screen. Start with the result judges care about; show the "how" second. Rehearse it against a timer three times; cut whatever makes it run over.

## Two-minute video
| Seconds | Content |
|---|---|
| 0-15 | The problem, in one concrete sentence about one real person |
| 15-90 | The product working: the golden path, screen recording, narrated |
| 90-110 | Why it is hard or new: one technical point, one line |
| 110-120 | What is next, team name |

Screen recording with voice-over beats a talking head. Check audio levels and resolution; watch the export once before uploading. If the video gates the final round, it deserves more time than any remaining feature.

## Three-minute pitch
1. **Hook** (15 s): the problem as a short story or one striking number, with its source.
2. **Demo** (90 s): live or recorded. The product is the pitch.
3. **How it works** (30 s): one diagram, what is real and what is mocked.
4. **Impact and next steps** (30 s): who uses it first, what it would take to get there.
5. **Close** (15 s): the one sentence you want repeated.

Map each rubric criterion to a moment in the pitch. If a weighted criterion has no moment, add one line for it. Do not read slides; do not list the tech stack unless a criterion rewards it.

## Judge questions to rehearse
Prepare a two-sentence answer for each:
- What part of this is actually working right now?
- What did you build during the event, and what existed before?
- How is this different from <the obvious existing product>?
- Who would use this first, and how do you know?
- What was the hardest technical problem?
- What happens with bad input / at scale / with real data?
- What would you do with another month?

Answer the first one honestly. Naming what is mocked, and why, reads as competence.

## Submission checklist
- [ ] Every required field and artefact from the rules is present (re-read the rules now, not from memory)
- [ ] Repo is public or shared with judges; no secrets committed; licence present if required
- [ ] README: what it is, a screenshot or GIF, how to run it in under five commands, what is real vs mocked, team
- [ ] Video link plays in a logged-out browser
- [ ] Deployed link works in a logged-out browser, or is removed
- [ ] Track or sponsor challenge selected correctly
- [ ] Submitted with buffer; confirmation received or screenshot taken
