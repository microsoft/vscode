/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import fs from 'fs';
import path from 'path';
import { resolvePackageDirectory } from '../esbuild-common.mts';
import { run } from '../esbuild-webview-common.mts';

const srcDir = path.join(import.meta.dirname, 'notebook');
const outDir = path.join(import.meta.dirname, 'notebook-out');
const katexDir = resolvePackageDirectory(import.meta.dirname, 'katex');

function postBuild(outDir: string) {
	fs.copyFileSync(
		path.join(katexDir, 'dist', 'katex.min.css'),
		path.join(outDir, 'katex.min.css'));

	const fontsDir = path.join(katexDir, 'dist', 'fonts');
	const fontsOutDir = path.join(outDir, 'fonts/');

	fs.mkdirSync(fontsOutDir, { recursive: true });

	for (const file of fs.readdirSync(fontsDir)) {
		if (file.endsWith('.woff2')) {
			fs.copyFileSync(path.join(fontsDir, file), path.join(fontsOutDir, file));
		}
	}
}

run({
	entryPoints: [
		path.join(srcDir, 'katex.ts'),
	],
	srcDir,
	outdir: outDir,
	// Both the notebook and its markdown-it plugin must use the KaTeX that supplies the fonts and CSS.
	additionalOptions: { alias: { katex: katexDir } },
}, process.argv, postBuild);
