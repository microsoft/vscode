---
title: "Sound"
kind: "foundation"
isDraft: true
aliases:
  - "Audio"
  - "Audio cues"
  - "Accessibility signals"
  - "Earcons"
---

# Sound

VS Code has [a shared set of interface sounds](../../../../src/vs/platform/accessibilitySignal/browser/media/) that covers common audio hint scenarios.

## Choose a sound

Pick by what the person needs to know, not by which feature raised the event: [Sameness signals sameness](principles.design.md#6-sameness-signals-sameness).

| Sound | Tells the person |
| --- | --- |
| **Outcomes** | |
| `error` | Something failed or is wrong |
| `warning` | Something needs attention, but hasn't failed |
| `taskFailed` | Work they started has failed |
| `taskCompleted` | Work they started has finished |
| `terminalCommandSucceeded` | Something they ran succeeded |
| `success` | Something succeeded, when no more specific sound fits |
| `confetti` | A positive acknowledgment of their action |
| **Actions** | |
| `save` | Their work was kept |
| `format` | Content was tidied up |
| `clear` | Content was removed or reset |
| `codeActionTriggered` | A requested action has started |
| `codeActionApplied` | A requested action took effect |
| **Where they are** | |
| `break` | Execution stops, or will stop, here |
| `foldedAreas` | Content is hidden here |
| `quickFixes` | Help is available here |
| `nextEditSuggestion` | A suggested change is ready |
| `diffLineInserted` | This was added |
| `diffLineDeleted` | This was removed |
| `diffLineModified` | This was changed |
| **Requests and changes** | |
| `requestSent` | Their request went out |
| `progress` | Something is still working |
| `responseReceived` | A reply arrived |
| `chatUserActionRequired` | Something is waiting on them |
| `chatEditModifiedFile` | Something changed on their behalf |
| `editsKept` | Proposed changes were accepted |
| `editsUndone` | Proposed changes were discarded |
| **Other** | |
| `voiceRecordingStarted` | Listening started |
| `voiceRecordingStopped` | Listening stopped |
| `terminalBell` | A running program wants attention |

## Match intensity to frequency

The more often a sound plays, the shorter it should be. A long sound that repeats while someone moves through code gets in their way. Compare these approximate durations when choosing:

| How often it plays | Audible length | Examples |
| --- | --- | --- |
| Many times a minute, such as while navigating lines | About 0.1–0.3 s | `error`, `warning`, `break`, `foldedAreas`, `diffLine*` |
| A few times a minute, such as after a quick action or a reply | About 0.3–0.5 s | `save`, `quickFixes`, `requestSent`, `responseReceived` |
| Occasionally, at the end of longer work | About 1 s | `taskCompleted`, `taskFailed`, `confetti` |

File lengths include silence. This command estimates the sound's duration by trimming the beginning and end below −50 dB; what a person hears also depends on playback conditions:

```sh
ffmpeg -i <sound>.mp3 -af "silenceremove=start_periods=1:start_duration=0.01:start_threshold=-50dB,areverse,silenceremove=start_periods=1:start_duration=0.01:start_threshold=-50dB,areverse,asetpts=N/SR/TB" -f null - 2>&1 | grep -o 'time=[0-9:.]*' | tail -1
```
