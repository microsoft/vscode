/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type * as vscode from 'vscode';
import { URI } from '../../../../util/vs/base/common/uri';
import { AbstractSearchService } from '../../../search/common/searchService';

/**
 * A minimal mock implementation of ISearchService for testing.
 */
export class MockSearchService extends AbstractSearchService {

	private _results: URI[] = [];

	public findFilesCallCount = 0;

	/** Sets the files every search resolves with. */
	setResults(results: URI[]): void {
		this._results = results;
	}

	async findFiles(): Promise<vscode.Uri[]> {
		this.findFilesCallCount++;
		return this._results as vscode.Uri[];
	}

	findTextInFiles(): Promise<vscode.TextSearchComplete> {
		return Promise.reject(new Error('Not implemented'));
	}

	findTextInFiles2(): vscode.FindTextInFilesResponse {
		throw new Error('Not implemented');
	}
}
