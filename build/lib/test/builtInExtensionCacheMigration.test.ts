/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { computeBuiltInDepsCacheKey } from '../../azure-pipelines/common/cacheKeys.ts';

test('built-in extension caches populated by unverified latest releases are not reused', () => {
	const extension = { name: 'publisher.extension', version: '1.0.0' };
	const previousVersionOnlyKey = createHash('sha256').update(`${extension.name}@${extension.version}`).digest('hex');
	const product = { builtInExtensions: [extension] };
	const pinnedKey = computeBuiltInDepsCacheKey(() => undefined, () => Buffer.from(JSON.stringify(product)));
	assert.notStrictEqual(pinnedKey, previousVersionOnlyKey);
});
