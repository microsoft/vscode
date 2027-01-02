/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { ExtensionIdentifier, IExtensionDescription } from '../../../../platform/extensions/common/extensions.js';
import { ExtensionPaths } from '../../common/extHostExtensionService.js';
import { findExtensionForModule } from '../../common/extHostRequireInterceptor.js';

suite('ExtHostRequireInterceptor', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const extension = { identifier: new ExtensionIdentifier('publisher.extension') } as IExtensionDescription;
	const otherExtension = { identifier: new ExtensionIdentifier('publisher.other') } as IExtensionDescription;
	const extensionLocation = URI.file('/extensions/publisher.extension');
	const otherExtensionLocation = URI.file('/extensions/publisher.other');
	const extensionPaths = {
		findSubstr(uri: URI) {
			if (uri.path.startsWith(`${extensionLocation.path}/`)) {
				return extension;
			}
			if (uri.path.startsWith(`${otherExtensionLocation.path}/`)) {
				return otherExtension;
			}
			return undefined;
		}
	} as unknown as ExtensionPaths;

	test('attributes a vscode require to the extension containing the module', () => {
		assert.strictEqual(
			findExtensionForModule(extensionPaths, URI.file('/extensions/publisher.extension/src/extension.js')),
			extension
		);
	});

	test('falls back to ancestor modules for workspace packages outside the extension', () => {
		assert.strictEqual(
			findExtensionForModule(
				extensionPaths,
				URI.file('/workspace/packages/supporting/src/index.js'),
				[URI.file('/extensions/publisher.extension/src/extension.js')]
			),
			extension
		);
	});

	test('searches all ancestor branches and uses the first extension that loaded the module', () => {
		assert.strictEqual(
			findExtensionForModule(
				extensionPaths,
				URI.file('/workspace/packages/supporting/src/index.js'),
				[
					URI.file('/workspace/packages/app/src/index.js'),
					URI.file('/extensions/publisher.extension/src/extension.js'),
					URI.file('/extensions/publisher.other/src/extension.js')
				]
			),
			extension
		);
	});

	test('returns undefined when neither the module nor any ancestor belongs to an extension', () => {
		assert.strictEqual(
			findExtensionForModule(
				extensionPaths,
				URI.file('/workspace/packages/supporting/src/index.js'),
				[URI.file('/workspace/packages/app/src/index.js')]
			),
			undefined
		);
	});
});
