---
description: VS Code test writing guidelines — unit tests, integration tests, snapshot tests, and clean teardown patterns. Reference when writing or updating tests.
applyTo: "{src/vs/**/test/**,**/*.test.ts,**/*.integrationTest.ts}"
---

# Writing Tests

Canonical reference: https://github.com/microsoft/vscode/wiki/Writing-Tests

## Test Types

| Type | File suffix | Location | Runs in |
|------|-------------|----------|---------|
| Unit tests | `.test.ts` | `src/vs/**/test/` | Browser, Electron, or Node.js (depends on layer) |
| Integration tests | `.integrationTest.ts` | `src/vs/**/test/` | Real external APIs |
| Extension tests | Standard extension test system | `extensions/*/` | Extension host |

## Running Tests

- **Unit tests:** `scripts/test.sh` (macOS/Linux) or `scripts/test.bat` (Windows)
  - Filter: `--grep <pattern>`
  - Glob: `--runGlob **/myFile.test.js`
- **Integration tests:** `scripts/test-integration.sh` or `scripts/test-integration.bat`
- **VS Code UI:** Use the [Selfhost Test Provider](https://marketplace.visualstudio.com/items?itemName=ms-vscode.vscode-selfhost-test-provider)

## Writing Unit Tests

Tests use Mocha's BDD interface (`suite`/`test`) with the `assert` module and `sinon` for mocks.

### Clean Teardown

Always use `ensureNoDisposablesAreLeakedInTestSuite()` to catch disposal leaks:

```typescript
suite('myTests', () => {
  const store = ensureNoDisposablesAreLeakedInTestSuite();

  test('example', () => {
    const disposable = store.add(new MyDisposable());
    // ...
  });
});
```

Always call `sinon.restore()` in `teardown` to avoid leaking mocks.

### Best Practices

- Write fast and deterministic unit tests. Do not use sleeps, arbitrary delays, or increased timeouts to work around race conditions.
- Synchronize asynchronous tests on explicit completion signals, such as promises, events, or observable state. Use fake timers when testing time-dependent behavior instead of waiting for wall-clock time.
- Minimize assertions per test — prefer one `assert.deepStrictEqual` snapshot over many fine-grained assertions
- Don't add tests to the wrong suite — find the relevant `suite` block
- Follow existing patterns (`describe`/`test` or `suite`/`test`) consistently within a file
- Don't stub globals (e.g., `(mainWindow as any).X = ...`) — make dependencies injectable instead
- For synchronous timer behavior, advance fake time synchronously and dispose timer-owning fixtures before restoring the real clock. Yielding to the event loop with fake timers installed can intercept cancellation of a native timer.
- In browser tests (including shared `test/common` tests), give Sinon clocks a non-empty `toFake` list containing only the APIs under test, e.g. `{ toFake: ['setTimeout', 'clearTimeout'] }`; local `const` configs/lists and spreads work. Keep `requestAnimationFrame` and `cancelAnimationFrame` real: restoring fake RAF discards queued frames, stranding `dom.ts`'s `scheduleAtNextAnimationFrame` with `animFrameRequested = true` and hanging later suites (#352995/#353285, #353489/#353546). `local/code-no-unrestricted-fake-timers` enforces this. Any unavoidable frame-by-frame physics exception needs a line-scoped explanation and guaranteed fixture disposal plus a shared RAF drain before clock restoration.
- When a fake serves both background work and the request under test, match injected errors to the intended request rather than letting whichever caller arrives first consume them.
- Before restarting or disposing a fixture, await background work whose completion the test asserts; an awaited mutation may only schedule discovery or publication. Prefer a passive completion signal when reading the result could itself initiate the work being tested.

### Snapshot Testing

Use `assertSnapshot` for Jest-like snapshot tests. Snapshots are written to a `__snapshots__` directory beside the test file on first run — verify the output is correct, then subsequent runs compare against it.
