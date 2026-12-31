/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { AppResourcePath } from '../../../../base/common/network.js';

/** Name of the built-in Browser Use plugin and its MCP server. */
export const BROWSER_USE_PLUGIN_NAME = 'browser-use';

/** Where the build packages the Browser Use plugin, relative to the app root (see `build/gulpfile.vscode.ts`). */
export const BROWSER_USE_PLUGIN_PATH: AppResourcePath = 'vs/../../copilot-plugins/browser-use';

/** Where `build/lib/preLaunch.ts` stages the Browser Use plugin when running from sources. */
export const BROWSER_USE_PLUGIN_DEV_PATH: AppResourcePath = 'vs/../../.build/copilot-plugins/browser-use';
