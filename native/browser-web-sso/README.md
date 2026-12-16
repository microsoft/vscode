# @vscode/browser-web-sso

A small Node-API addon that calls the operating system web sign-in APIs for the integrated browser (`src/vs/platform/browserView`), so that Microsoft Entra sign-in in the integrated browser can use the device's identity, like Chromium does.

- **Windows** (`src/windows`): `IProofOfPossessionCookieInfoManager::GetCookieInfoForUri`, on a dedicated single-threaded COM apartment thread. VS Code calls it from a utility process.
- **macOS** (`src/macos`): `ASAuthorizationSingleSignOnProvider` requests to an Enterprise SSO extension, and the managed `com.apple.extensiblesso` preferences. VS Code calls it from the main process, on the main thread; the blocking `canPerformAuthorization` check runs on a background queue.
- **Linux**: builds an empty module. It isn't packaged.

The addon only wraps the platform APIs. The Microsoft Entra protocol (which URLs, which request options, how to turn the response into request headers and cookies) stays in TypeScript.

It is a `file:` dependency of the root `package.json`, so `pnpm install` builds it against Electron like the other native dependencies. After changing the sources, run `pnpm install --force` or `npx node-gyp rebuild` with the Electron headers from this folder, and bump `version` so that existing `node_modules` folders pick up the change.
