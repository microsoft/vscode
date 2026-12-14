# Context engine

Module: `common/contextEngine/contextEngine.ts`. Status: built and unit tested, not wired into `buildBriefing`.

`selectContext(query, candidates, budget, now)` ranks context notes or files for a briefing. The score is keyword overlap with the query (share of query words found) plus a recency bonus of 0.25 that halves every seven days. Candidates are taken in score order, ties broken by id, and a candidate is skipped when it would exceed the token budget, so the selection never exceeds the budget and is deterministic for the same input and `now`.
