# Action Platform

**Notice:** This extension is bundled with Action Studio. It can be disabled but not uninstalled.

## Features

- Sign in to an Action Platform server with the OAuth device flow; the token lives in the editor's secret storage.
- Status bar with account, organization and server.
- Action Platform Dark and Light color themes.
- `platform.toml` snippets and JSON Schema.

## platform.toml schema

`schemas/platform.schema.json` is registered for `platform.toml` through `tomlValidation`, which Even Better TOML reads. Without that, add at the top of the file:

```toml
#:schema ./path/to/platform.schema.json
```
