/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { Location } from 'jsonc-parser';
import { XHRRequest } from 'request-light';
import { Uri } from 'vscode';
import { ISuggestionsCollector } from '../features/jsonContributions';
import { PackageJSONContribution } from '../features/packageJSONContribution';

suite('PackageJSONContribution', () => {
	test('collectScopedPackages encodes scope and name and uses registry.npmjs.org', async () => {
		let requestedUrl: string | undefined;
		const xhr = (async (options: { url: string }) => {
			requestedUrl = options.url;
			return { status: 200, responseText: '{"objects":[]}' };
		}) as unknown as XHRRequest;

		const contribution = new PackageJSONContribution(xhr, 'npm');
		const location = {
			matches: (pattern: readonly (string | number)[]) => pattern.length === 1 && pattern[0] === 'dependencies'
		} as Location;
		const collector: ISuggestionsCollector = {
			add: () => { },
			error: () => { },
			log: () => { },
			setAsIncomplete: () => { }
		};

		await contribution.collectPropertySuggestions(
			Uri.file('/workspace/package.json'),
			location,
			'@my&scope/pkg&size=1#frag',
			true,
			true,
			collector
		);

		assert.strictEqual(
			requestedUrl,
			'https://registry.npmjs.org/-/v1/search?text=scope:my%26scope%20pkg%26size%3D1%23frag&size=250'
		);
	});
});
