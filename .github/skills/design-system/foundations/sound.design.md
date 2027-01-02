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

Familiar cues help people recognize what happened without looking. Follow [sameness signals sameness](principles.design.md#6-sameness-signals-sameness) so what people learn in one part of VS Code carries over to another.

- **Reuse** when the existing sound tells people enough to act without guessing which event happened.
- **Consider a new sound** when it conveys something other feedback doesn't, and that benefit is worth another cue to learn. [Discuss the tradeoff](../../accessibility/SKILL.md#4-accessibility-signals-sounds--announcements) before adding one.

Use **Plays for** to see which events already use each sound. If people need to tell the new event apart from one of those by ear, don't reuse that sound.

| Sound | Tells the person | Plays for |
| --- | --- | --- |
| **Outcomes** | | |
| `error` | Something failed or is wrong | Errors on a line or at the cursor, failed terminal commands, no inlay hints, dictation disconnected |
| `warning` | Something needs attention, but hasn't failed | Warnings on a line or at the cursor |
| `taskFailed` | Work they started has failed | Tasks, notebook cells |
| `taskCompleted` | Work they started has finished | Tasks, notebook cells |
| `terminalCommandSucceeded` | Something they ran succeeded | Terminal commands |
| `confetti` | A positive acknowledgment of their action | Marking a session done, marking a response helpful |
| `success` | Something succeeded, when no more specific sound fits | |
| **Actions** | | |
| `save` | Their work was kept | Saving |
| `format` | Content was tidied up | Formatting |
| `clear` | Content was removed or reset | Clearing the terminal, output, search, debug console, or notifications |
| `codeActionTriggered` | A requested action has started | Code actions |
| `codeActionApplied` | A requested action took effect | Code actions |
| **Where they are** | | |
| `break` | Execution stops, or will stop, here | Breakpoints, debugger stops |
| `foldedAreas` | Content is hidden here | Folded regions |
| `quickFixes` | Help is available here | Quick fixes, inline suggestions, terminal quick fixes |
| `nextEditSuggestion` | A suggested change is ready | Next edit suggestions |
| `diffLineInserted` | This was added | Diff lines |
| `diffLineDeleted` | This was removed | Diff lines |
| `diffLineModified` | This was changed | Diff lines |
| **Requests and changes** | | |
| `requestSent` | Their request went out | Chat requests |
| `progress` | Something is still working | Progress |
| `responseReceived1`–`responseReceived4` | A reply arrived | Chat responses |
| `chatUserActionRequired` | Something is waiting on them | Chat confirmations |
| `chatEditModifiedFile` | Something changed on their behalf | Chat file edits |
| `editsKept` | Proposed changes were accepted | Chat edits |
| `editsUndone` | Proposed changes were discarded | Chat edits |
| **Other** | | |
| `voiceRecordingStarted` | Listening started | Dictation, voice mode |
| `voiceRecordingStopped` | Listening stopped | Dictation, voice mode |
| `terminalBell` | A running program wants attention | Terminal bell |

## Match intensity to frequency

The more often a sound plays, the shorter it should be. A long sound that repeats while someone moves through code gets in their way. Compare these approximate durations when choosing:

| How often it plays | Audible length | Examples |
| --- | --- | --- |
| Many times a minute, such as while navigating lines | About 0.1–0.3 s | `error`, `warning`, `break`, `foldedAreas`, `diffLine*` |
| A few times a minute, such as after a quick action or a reply | About 0.3–0.5 s | `save`, `quickFixes`, `requestSent`, `responseReceived*` |
| Occasionally, at the end of longer work | About 1 s | `taskCompleted`, `taskFailed`, `confetti` |

File lengths include silence. This command estimates the sound's duration by trimming the beginning and end below −50 dB; what a person hears also depends on playback conditions:

```sh
ffmpeg -i <sound>.mp3 -af "silenceremove=start_periods=1:start_duration=0.01:start_threshold=-50dB,areverse,silenceremove=start_periods=1:start_duration=0.01:start_threshold=-50dB,areverse,asetpts=N/SR/TB" -f null - 2>&1 | grep -o 'time=[0-9:.]*' | tail -1
```
