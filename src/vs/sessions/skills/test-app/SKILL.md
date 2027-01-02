---
name: test-app
description: Test a web app and show the user a recording with the result of each check. Use when asked to test the app, or to show or prove that a change to a web app works, also at the end of a larger task such as "fix this and show me it works". Use it instead of record-video for that.
---
<!-- Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT License. -->

1. **Choose the steps** the way a user would test the change. Read the request and the changes of this chat, and pick the one flow that shows whether the change works, in 2 to 6 steps, with a case that could break, such as an invalid value. Take what each step must show from the request, not from what the app shows now.
2. **Start the app** with the project's own command, unless it is running, and call `testApp` once with all steps. If the app does not start, tell the user and stop. If it needs a sign-in, open it with `openBrowserPage`, ask the user to sign in, and stop. If you do not have `testApp`, say that it needs the browser tools of VS Code on the desktop, and stop.
3. **Report in one or two sentences**, as the user already sees every result. If the app is wrong, say what is wrong and stop: do not fix it unless the user asked for that. If only your test was wrong, correct it and test again.
