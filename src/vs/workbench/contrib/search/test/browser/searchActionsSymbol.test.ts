/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { isWeb, OperatingSystem } from '../../../../../base/common/platform.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { KeybindingResolver } from '../../../../../platform/keybinding/common/keybindingResolver.js';
import { KeybindingsRegistry } from '../../../../../platform/keybinding/common/keybindingsRegistry.js';
import { ResolvedKeybindingItem } from '../../../../../platform/keybinding/common/resolvedKeybindingItem.js';
import { USLayoutResolvedKeybinding } from '../../../../../platform/keybinding/common/usLayoutResolvedKeybinding.js';
import '../../browser/searchActionsSymbol.js';
import { SearchCommandIds } from '../../common/constants.js';

suite('Workspace Symbol Keybindings', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('prefers the browser shortcut on web without losing the standard shortcut', () => {
		const command = SearchCommandIds.ShowAllSymbolsActionId;
		const getShortcutLabels = (os: OperatingSystem) => {
			const defaults = KeybindingsRegistry.getDefaultKeybindingsForOS(os)
				.flatMap(item => item.command === command && item.keybinding
					? USLayoutResolvedKeybinding.resolveKeybinding(item.keybinding, os)
						.map(keybinding => new ResolvedKeybindingItem(keybinding, item.command, item.commandArgs, item.when ?? undefined, true, null, false))
					: []);
			const resolver = new KeybindingResolver(defaults, [], () => { });
			return resolver.lookupKeybindings(command).map(item => item.resolvedKeybinding?.getUserSettingsLabel());
		};

		assert.deepStrictEqual({
			windows: getShortcutLabels(OperatingSystem.Windows),
			linux: getShortcutLabels(OperatingSystem.Linux),
			mac: getShortcutLabels(OperatingSystem.Macintosh),
		}, isWeb ? {
			windows: ['ctrl+shift+alt+t', 'ctrl+t'],
			linux: ['ctrl+shift+alt+t', 'ctrl+t'],
			mac: ['shift+alt+cmd+t', 'cmd+t'],
		} : {
			windows: ['ctrl+t'],
			linux: ['ctrl+t'],
			mac: ['cmd+t'],
		});
	});
});
