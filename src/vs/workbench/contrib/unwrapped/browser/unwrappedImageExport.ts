/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../base/common/buffer.js';
import { Schemas } from '../../../../base/common/network.js';
import { joinPath } from '../../../../base/common/resources.js';
import { localize } from '../../../../nls.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../platform/files/common/files.js';

/** The image's file name; a single page adds its id, so a set of pages saves side by side. */
export function unwrappedExportFileName(year: number, page?: string): string {
	const suffix = page?.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
	return suffix ? `VS-Code-Reflections-${year}-${suffix}.png` : `VS-Code-Reflections-${year}.png`;
}

/** Encodes and saves the shared image. The canvas holds only the privacy-filtered story card, never a screenshot of the workbench. */
export class UnwrappedImageExport {
	constructor(
		@IFileDialogService private readonly fileDialogService: IFileDialogService,
		@IFileService private readonly fileService: IFileService,
	) { }

	async encode(canvas: HTMLCanvasElement): Promise<Uint8Array> {
		const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error(localize('unwrapped.export.encodeFailed', "The summary image could not be encoded."))), 'image/png'));
		return new Uint8Array(await blob.arrayBuffer());
	}

	async save(canvas: HTMLCanvasElement, fileName: string): Promise<void> {
		const data = await this.encode(canvas);
		const destination = await this.fileDialogService.showSaveDialog({
			title: localize('unwrapped.export.dialog', "Save VS Code Reflections Image"),
			defaultUri: joinPath(await this.fileDialogService.defaultFilePath(), fileName),
			filters: [{ name: 'PNG', extensions: ['png'] }],
			availableFileSystems: [Schemas.file],
		});
		if (destination) {
			await this.fileService.writeFile(destination, VSBuffer.wrap(data));
		}
	}
}
/** Splits even unbroken localized text so every exported line fits the canvas. */
export function wrapUnwrappedText(text: string, measure: (text: string) => number, maxWidth: number): string[] {
	const lines: string[] = [];
	let line = '';
	for (const character of text) {
		if (line && measure(line + character) > maxWidth) {
			if (character === ' ') {
				lines.push(line.trimEnd());
				line = '';
				continue;
			}
			const boundary = line.lastIndexOf(' ');
			if (boundary > 0) {
				lines.push(line.slice(0, boundary).trimEnd());
				line = line.slice(boundary + 1);
			} else {
				lines.push(line.trimEnd());
				line = '';
			}
		}
		line += character;
	}
	if (line) {
		lines.push(line.trimEnd());
	}
	return lines;
}
