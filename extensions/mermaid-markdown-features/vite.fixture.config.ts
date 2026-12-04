/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { componentExplorer } from '../../build/vite/node_modules/@vscode/component-explorer-vite-plugin/dist/index.js';
import path from 'node:path';
import { defineConfig } from '../../build/vite/node_modules/vite/dist/node/index.js';

const extensionDir = import.meta.dirname;
const rootDir = path.resolve(extensionDir, '../..');

export default defineConfig({
	root: extensionDir,
	base: './',
	plugins: [
		componentExplorer({
			include: path.join(extensionDir, 'preview-src/**/*.fixture.ts'),
			build: 'explorer-only',
		}),
	],
	resolve: {
		alias: [
			{
				find: '@vscode/component-explorer/viewer',
				replacement: path.join(rootDir, 'build/vite/node_modules/@vscode/component-explorer/dist/viewer.js'),
			},
			{
				find: '@vscode/component-explorer/styles.css',
				replacement: path.join(rootDir, 'build/vite/node_modules/@vscode/component-explorer/dist/component-explorer.css'),
			},
			{
				find: '@vscode/component-explorer',
				replacement: path.join(rootDir, 'build/vite/node_modules/@vscode/component-explorer/dist/index.js'),
			},
		],
	},
	server: {
		host: '127.0.0.1',
		port: 5183,
		fs: {
			allow: [rootDir],
		},
	},
});
