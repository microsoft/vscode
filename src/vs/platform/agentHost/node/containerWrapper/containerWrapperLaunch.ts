/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** The file name of the wrapper's executable in this folder, which tools run as their Docker CLI. */
export const containerWrapperScriptName = 'containerWrapper.sh';

/**
 * The environment variable with the Node.js runtime that {@link containerWrapperScriptName} runs the wrapper with, e.g.
 * VS Code's executable, which it runs with `ELECTRON_RUN_AS_NODE=1`. Without it, the script runs `node` on the `PATH`.
 */
export const containerWrapperNodeEnvironmentVariable = 'VSCODE_CONTAINER_WRAPPER_NODE';

/**
 * The environment variable with the path of Apple's `container` CLI that {@link containerWrapperScriptName} runs. Without it,
 * the wrapper looks up `container` on the `PATH` or in `/usr/local/bin`.
 */
export const containerWrapperContainerPathEnvironmentVariable = 'VSCODE_CONTAINER_WRAPPER_CONTAINER_PATH';
