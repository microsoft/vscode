/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const { outputFiles } = await build({
	entryPoints: ['scripts/desktop-preview/preview.mts'],
	bundle: true,
	write: false,
	format: 'esm',
	minify: true,
	legalComments: 'inline',
});
const script = outputFiles[0].text;
if (/<\/script/i.test(script)) {
	throw new Error('Cannot embed a script containing an HTML script end tag.');
}
const hash = createHash('sha256').update(script).digest('base64');
const dir = new URL('../scripts/desktop-preview/', import.meta.url);
const template = await readFile(new URL('index.html', dir), 'utf8');
const dependency = new URL('../node_modules/@novnc/novnc/', dir);
const notices = await Promise.all(['LICENSE.txt', 'docs/LICENSE.MPL-2.0', 'docs/LICENSE.BSD-2-Clause', 'docs/LICENSE.BSD-3-Clause', 'vendor/pako/LICENSE']
	.map(path => readFile(new URL(path, dependency), 'utf8')));
const noticeText = notices.join('\n\n').replaceAll('&', '&amp;').replaceAll('<', '&lt;');
await mkdir(new URL('out/', dir), { recursive: true });
await writeFile(new URL('out/index.html', dir), template
	.replace('SCRIPT_HASH', hash)
	.replace('THIRD_PARTY_NOTICES', () => noticeText)
	.replace('/* VIEWER_BUNDLE */', () => script));
console.log('Open scripts/desktop-preview/out/index.html in the Integrated Browser.');
