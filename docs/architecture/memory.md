# Task memory

Module: `common/contextEngine/memory.ts`. Status: built and unit tested, not wired.

A task memory is a list of facts, each with text, source, creation time and an optional ttl. `rememberFact` replaces a fact with the same normalized text and keeps only the newest `maxFacts`. `pruneMemory` drops expired facts and `renderMemory` prints the live ones as a markdown list. Persistence is left to the `IMemoryPort` interface (`load`, `save`); no implementation exists yet.
