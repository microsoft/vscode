/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../../base/common/uri.js';
import { Event, Emitter } from '../../../../../base/common/event.js';
import { localize } from '../../../../../nls.js';
import { IDecorationsProvider, IDecorationData } from '../../../../services/decorations/common/decorations.js';
import { listInvalidItemForeground, listDeemphasizedForeground } from '../../../../../platform/theme/common/colorRegistry.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { explorerRootErrorEmitter } from './explorerViewer.js';
import { ExplorerItem, ExplorerModel } from '../../common/explorerModel.js';
import { toErrorMessage } from '../../../../../base/common/errorMessage.js';

export function provideDecorations(fileStat: ExplorerItem): IDecorationData | undefined {
	if (fileStat.isRoot && !fileStat.layout && fileStat.error) {
		return {
			tooltip: localize('canNotResolve', "Unable to resolve workspace folder ({0})", toErrorMessage(fileStat.error)),
			letter: '!',
			color: listInvalidItemForeground,
		};
	}
	if (fileStat.isSymbolicLink) {
		return {
			tooltip: localize('symbolicLlink', "Symbolic Link"),
			letter: '\u2937'
		};
	}
	if (fileStat.isUnknown) {
		return {
			tooltip: localize('unknown', "Unknown File Type"),
			letter: '?'
		};
	}
	if (fileStat.isExcluded) {
		return {
			color: listDeemphasizedForeground,
		};
	}

	return undefined;
}

/**
 * Provides the explorer specific file decorations (symbolic link, unknown file
 * type, excluded, unresolvable root). The decorations are computed from the
 * explorer model and therefore apply to the whole window: register this provider
 * only once per window, otherwise every registration contributes its own badge
 * and decorations render multiple times.
 */
export class ExplorerDecorationsProvider implements IDecorationsProvider {

	readonly label: string = localize('label', "Explorer");
	private readonly _onDidChange = new Emitter<URI[]>();
	private readonly toDispose = new DisposableStore();

	constructor(private readonly model: ExplorerModel) {
		this.toDispose.add(this._onDidChange);
		this.toDispose.add(model.onDidChangeRoots(() => {
			this._onDidChange.fire(model.roots.flatMap(root => Array.from(root.searchFolders, folder => folder.directory)));
		}));
		this.toDispose.add(explorerRootErrorEmitter.event((item => {
			this._onDidChange.fire([item.resource]);
		})));
	}

	get onDidChange(): Event<URI[]> {
		return this._onDidChange.event;
	}

	async provideDecorations(resource: URI): Promise<IDecorationData | undefined> {
		const fileStat = this.model.findClosest(resource);
		if (!fileStat) {
			throw new Error('ExplorerItem not found');
		}

		return provideDecorations(fileStat);
	}

	dispose(): void {
		this.toDispose.dispose();
	}
}
