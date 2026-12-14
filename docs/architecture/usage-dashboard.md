# Usage dashboard model

Module: `common/contextEngine/dashboard.ts`. Status: built and unit tested, no UI yet.

`buildUsageDashboard(records)` aggregates usage records into a total and rows per task, provider and day (sorted by key), with input, output, cache read, cost and saved tokens. It has no DOM dependency. Saved tokens come only from optimizer estimates attached to a record.

Savings are only measured by the included benchmark helper (`benchmarkOutputOptimizer`), which compares estimated token counts of given input before and after optimization. They are not yet validated on real runs, and nothing here claims a measured saving.
