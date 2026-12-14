# Checkpoints

Module: `common/contextEngine/checkpoints.ts`. Status: wired into the task engine.

`createCheckpoint` records the state of a finished task stage together with a SHA-1 hash of its inputs, computed in key order by `hashInputs`. `restoreCheckpoint` returns the saved state only when the stage matches and the inputs hash is unchanged.

## Wiring

- `IEnginePorts.checkpoints` is an optional `ICheckpointPort`. Without it the engine behaves as before.
- In the workbench, `actionPlatformTaskEngineService.ts` implements the port with `loadCheckpoint` and `saveCheckpoint` of the tasks service, which keep one checkpoint per stage in `tasks/<id>.checkpoints.json` next to the task file, written atomically like the task file.
- Only the Tests and Quality stages are checkpointed. Agent, Push, CI, AutoReview and Deploy always run. Push is idempotent on its own and re-links the pull request.
- The inputs of a checkpointed stage are the stage, branch, worktree path, base branch, HEAD commit sha, the test command (Tests) and the quality commands (Quality).
- After a stage finishes and moves to its normal next stage (Tests to Quality, Quality to Commit), the engine saves a checkpoint with that next stage and the stage output. A stage that sent the agent back to fix something is not saved.
- Before running a checkpointed stage, the engine computes its inputs again. When the checkpoint matches, it records the stage as done with input `skipped (checkpoint)`, keeps the saved output and moves to the saved next stage.
- Anything uncertain runs the stage: no port, a dirty worktree, no branch, no commit, an error reading git or the file, a missing or non matching checkpoint.
