# Read-only desktop preview

This developer sample runs a noVNC viewer inside VS Code's Integrated Browser. The desktop is synthetic: the sample sends framebuffer updates over an in-memory RFB channel, not from an active session. It does not install an extension, start a server, open a sandbox port, or request sign-in.

1. From the repository root with development dependencies installed, run `pnpm run desktop-preview`.
2. Open [out/index.html](./out/index.html) in a trusted local workspace. Use **Open in Integrated Browser** from the editor title menu. The generated file is self-contained and also works in a local Chromium browser.
3. Expect a blue desktop labeled **Frame 1**. Choose **Advance Sample Frame**: the desktop turns green and shows **Frame 2**. Clicking or typing on the desktop does not change it. **Disconnect Sample** removes the display; **Connect Sample** starts again at frame 1.

To recheck the rendered pixels, disconnect and reconnect with the repository's Chromium installation, run `node --test scripts/desktop-preview/preview.test.mts` after building the page.

The [viewer](./watchDesktop.mts) accepts a binary channel from its caller, not an address or credentials. A live provider would have to authorize viewing the selected session and enforce read-only access on the server before supplying that channel. Client-side `viewOnly` controls input behavior; it does not grant or enforce server access. The sample does not implement that provider, and its content security policy prohibits network connections.
