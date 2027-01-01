# Codex app-server protocol types

[codexProtocol.ts](./codexProtocol.ts) contains the types from `codex app-server generate-ts --experimental`. The generator sorts the exports by name and records the Codex version once. A version bump with no API or documentation changes updates only that line.

Use `import type` from the generated module. When the root and `v2` define the same name, the `v2` export has a `V2` prefix.

```ts
import type { ClientRequest, Thread, V2WebSearchAction } from './protocol/generated/codexProtocol.js';
```

## Pinning

Keep [`build/codex/codex-version.txt`](../../../../../../../../build/codex/codex-version.txt) in sync with the `@openai/codex` dev dependency. Run `pnpm install` after you change the dependency.

## Regenerating

Do not edit the generated file by hand. Run this command from the repository root:

```sh
pnpm run codex:gen-protocol
```

The generator replaces the contents of this directory except `README.md`. It fails if the binary version differs from the pin. Use `--no-version-check` only for local experiments.

## Binary resolution

The generator looks for codex in this order:

1. `$CODEX_BIN` environment variable
2. The platform binary package resolved from the installed `@openai/codex` package, including pnpm's isolated dependency layout
3. `node_modules/@openai/codex-<platform>-<arch>/.../bin/codex` (standalone platform package)
4. `which codex` (PATH fallback)

## CI freshness check

When a PR changes the generated output or the version pin, CI regenerates the module in a temporary directory. The check fails if the committed output differs or includes stale files. Run it locally with:

```sh
pnpm run codex:check-protocol
```

