/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { LegacyLinesDiffComputer } from './legacyLinesDiffComputer.js';
import { DefaultLinesDiffComputer } from './defaultLinesDiffComputer/defaultLinesDiffComputer.js';
import { getExternalLinesDiffComputer } from './externalLinesDiffComputer.js';
import { ILinesDiffComputer } from './linesDiffComputer.js';

export const linesDiffComputers = {
	getLegacy: () => new LegacyLinesDiffComputer(),
	/** The built-in algorithm. Only used for raw character changes and if `@vscode/diff` cannot be loaded at all. */
	getDefault: () => new DefaultLinesDiffComputer(),
	/** The TypeScript backend of `@vscode/diff`. Rejects only if the package cannot be loaded. */
	getPackageTs: () => getExternalLinesDiffComputer(false),
	/** The wasm backend of `@vscode/diff`. Rejects if wasm cannot be loaded, e.g. with a CSP without `wasm-unsafe-eval`. */
	getPackageWasm: () => getExternalLinesDiffComputer(true),
	/** Loads both backends of `@vscode/diff` ahead of time, e.g. before tests that run on fake timers. Never rejects. */
	preloadPackage: async (): Promise<void> => { await Promise.allSettled([getExternalLinesDiffComputer(true), getExternalLinesDiffComputer(false)]); },
} satisfies Record<string, () => ILinesDiffComputer | Promise<ILinesDiffComputer> | Promise<void>>;
