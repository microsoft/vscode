# Checkpoints

Module: `common/contextEngine/checkpoints.ts`. Status: built and unit tested, not wired.

`createCheckpoint` records the state of a finished task stage together with a SHA-1 hash of its inputs, computed in key order by `hashInputs`. `restoreCheckpoint` returns the saved state only when the stage matches and the inputs hash is unchanged, so a stage can be skipped safely on resume. Storage is left to the `ICheckpointPort` interface.
