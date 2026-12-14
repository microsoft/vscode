# Usage dashboard

Module: `common/contextEngine/dashboard.ts`. UI: `browser/actionPlatformUsageDashboard.ts` with `browser/media/actionPlatformUsageDashboard.css`.

`buildUsageDashboard(records)` aggregates usage records into a total and rows per task, provider and day (sorted by key), with input, output, cache read, cache write, requests, cost and saved tokens. It has no DOM dependency. Saved tokens come only from optimizer estimates attached to a record.

`taskUsageRecords(tasks)` turns the `usage` of every lane into one record per lane, with the lane provider and the UTC day of the task's last update. Lane usage is cumulative, so a task that ran over several days is counted on the day it was last updated.

## Wiring

- Command `actionPlatform.openUsage` ("Action Platform: Open Usage") opens a singleton editor page.
- The page reads every task from the tasks service and re-renders when tasks change.
- It shows totals (input, output, cache read, cache write, requests, cost) and one table per task, provider and day, each row with a bar sized by its tokens relative to the largest row of the table. With no usage it shows an empty state.
- The Mission Control task header "More Actions" menu links to it.
- Saved tokens are not shown on the page, because the engine does not attach optimizer estimates to lane usage yet.

Savings are only measured by the included benchmark helper (`benchmarkOutputOptimizer`), which compares estimated token counts of given input before and after optimization. They are not validated on real runs, and nothing here claims a measured saving.
