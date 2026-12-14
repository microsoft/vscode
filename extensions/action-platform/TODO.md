# Action Platform extension: pending

- Deferred by user: views de projetos, apps e deployments (tree views, list endpoints in the API client, refresh and openInBrowser commands). Web URLs `/projects/{projectId}/apps/{appId}` are verified for openInBrowser.
- No TOML language is registered in the repo: snippets and `tomlValidation` only take effect with a TOML extension (e.g. Even Better TOML). Bundling a TOML grammar is still open.
- No refresh token on the platform: a 401 removes the session and asks to sign in again.
- Activity bar icon and extension icon still use the `$(rocket)` codicon; the platform logo (apps/web/app/icon.svg) is not adapted yet.
- No unit tests yet for the device flow and the API client.
