/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import * as fs from 'node:fs';
import * as path from 'node:path';
import { resolvePackageDirectory } from '../esbuild-common.mts';
import { run } from '../esbuild-extension-common.mts';
import { updateMarkdownEditorManifestFiles } from './scripts/updateMarkdownEditorPackageJson.mts';

const srcDir = path.join(import.meta.dirname, 'src');
const outDir = path.join(import.meta.dirname, 'dist', 'browser');

/**
 * Copy the language server worker main file to the output directory.
 */
async function copyServerWorkerMain(outDir: string): Promise<void> {
	const srcPath = path.join(resolvePackageDirectory(import.meta.dirname, 'vscode-markdown-languageserver'), 'dist', 'browser', 'workerMain.js');
	const destPath = path.join(outDir, 'serverWorkerMain.js');
	await fs.promises.copyFile(srcPath, destPath);
}

run({
	platform: 'browser',
	entryPoints: {
		'extension': path.join(srcDir, 'extension.browser.ts'),
	},
	srcDir,
	outdir: outDir,
	beforeBuild: () => updateMarkdownEditorManifestFiles('write'),
	additionalOptions: {
		alias: {
			'path': 'path-browserify',
			'node:path': 'path-browserify',
		},
		tsconfig: path.join(import.meta.dirname, 'tsconfig.browser.json'),
	},
}, process.argv, copyServerWorkerMain);
