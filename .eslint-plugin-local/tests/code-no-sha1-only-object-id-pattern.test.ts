/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RuleTester } from 'oxlint/plugins-dev';
import { suite, test } from 'node:test';
import rule from '../code-no-sha1-only-object-id-pattern.ts';

RuleTester.describe = suite;
RuleTester.it = test;

const sha1Only = [{ messageId: 'sha1Only' }];

new RuleTester({ languageOptions: { sourceType: 'module', parserOptions: { lang: 'ts' } } }).run('code-no-sha1-only-object-id-pattern', rule, {
	valid: [
		`const objectId = /^(?:[0-9a-f]{64}|[0-9a-f]{40})$/i;`,
		`const OBJECT_ID = '(?:[0-9a-f]{64}|[0-9a-f]{40})';`,
		`const shortHash = /\\b[0-9a-f]{7,40}\\b/;`,
		`const message = 'Expected {0} of {1}';`,
	],
	invalid: [
		{ code: `const commit = /^[0-9a-f]{40}$/;`, errors: sha1Only },
		{ code: `const commitRegex = new RegExp('([0-9a-f]{40})\\n', 'gm');`, errors: sha1Only },
		{ code: 'const refRegex = new RegExp(`^(refs/[^\\0]+)\\0([0-9a-f]{40})${suffix}`);', errors: sha1Only },
	],
});
