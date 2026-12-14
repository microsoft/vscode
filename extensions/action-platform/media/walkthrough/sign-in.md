# Sign in to Action Platform

1. Run **Action Platform: Sign in** or click the status bar item.
2. Enter the platform server URL, if `actionPlatform.serverUrl` is empty.
3. The browser opens the confirmation page and the code is copied to the clipboard. Confirm the code.
4. The editor issues a token with the scope from `actionPlatform.tokenScope` and shows account, organization and server in the status bar.

When the token expires or is revoked, the session is removed and the editor asks you to sign in again.
