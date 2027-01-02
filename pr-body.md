Closes #353257

## Summary

Fixes the relative time display bug where times like "59 min 45 sec" show as "60 mins ago" instead of properly rolling over to "1 hr ago".

## Problem

The `fromNow()` function in `src/vs/base/common/date.ts` used `Math.round()` for computing relative time values. This caused premature rounding:
- 59 min 45 sec = 3585 seconds → 3585/60 = 59.75 → rounds to 60 → shows "60 mins" but should be "1 hr"
- 23 hr 40 min → rounds to 24 hrs → should be "1 day"

## Solution

Changed all time unit calculations from `Math.round()` to `Math.floor()`:
- minutes: `Math.floor(seconds / 60)`
- hours: `Math.floor(seconds / 3600)`
- days: `Math.floor(seconds / 86400)`
- weeks: `Math.floor(seconds / 604800)`
- months: `Math.floor(seconds / 2592000)`
- years: `Math.floor(seconds / 31536000)`

This ensures values only roll over to the next unit when they actually cross the full threshold.

## Testing

| Time | Before | After |
|------|--------|-------|
| 59 min 45 sec | 60 mins | 59 mins |
| 23 hr 40 min | 24 hrs | 23 hrs |
| 6 days 18 hr | 7 days | 6 days |
| 350 days | 12 mos | 11 mos |