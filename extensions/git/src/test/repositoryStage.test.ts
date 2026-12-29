/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as path from 'path';
import { Uri } from 'vscode';
import { Repository } from '../repository';

interface IStageHarness {
	readonly repository: { stage(filePath: string, data: Uint8Array): Promise<void> };
	readonly _onDidChangeOriginalResource: { fire(uri: Uri): void };
	run<T>(operation: unknown, fn: () => Promise<T>): Promise<T>;
	closeDiffEditors(indexResources: string[], workingTreeResources: string[], ignoreSetting?: boolean): void;
}

suite('Repository - stage', () => {
	test('passes full resource fsPath to closeDiffEditors instead of spreading characters', async () => {
		const resource = Uri.file(path.join(path.sep, 'repos', 'sample', 'file.ts'));
		const staged: string[] = [];
		const closed: { indexResources: string[]; workingTreeResources: string[] }[] = [];
		const fired: Uri[] = [];

		const harness: IStageHarness = {
			repository: {
				stage: async (filePath: string) => {
					staged.push(filePath);
				}
			},
			_onDidChangeOriginalResource: {
				fire: (uri: Uri) => {
					fired.push(uri);
				}
			},
			run: async (_operation, fn) => fn(),
			closeDiffEditors: (indexResources, workingTreeResources) => {
				closed.push({ indexResources, workingTreeResources });
			}
		};

		await Repository.prototype.stage.call(harness as unknown as Repository, resource, 'hello', 'utf8');

		assert.deepStrictEqual(staged, [resource.fsPath]);
		assert.deepStrictEqual(fired, [resource]);
		assert.deepStrictEqual(closed, [{ indexResources: [], workingTreeResources: [resource.fsPath] }]);
	});
});
