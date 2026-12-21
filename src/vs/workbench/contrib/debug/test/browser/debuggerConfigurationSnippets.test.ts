/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { IAdapterManager, IDebuggerContribution } from '../../common/debug.js';
import { Debugger } from '../../common/debugger.js';
import { SnippetParser } from '../../../../../editor/contrib/snippet/browser/snippetParser.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { TestTextResourcePropertiesService } from '../../../../../editor/test/common/services/testTextResourcePropertiesService.js';
import { ExtensionIdentifier, IExtensionDescription, TargetPlatform } from '../../../../../platform/extensions/common/extensions.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';

suite('Debug - Debugger configuration snippets', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const configurationService = new TestConfigurationService();
	const textResourcePropertiesService = new TestTextResourcePropertiesService(configurationService);
	const extensionDescription: IExtensionDescription = {
		id: 'adapter',
		identifier: new ExtensionIdentifier('adapter'),
		name: 'adapter',
		version: '1.0.0',
		publisher: 'vscode',
		extensionLocation: URI.file('/a/b/c/'),
		isBuiltin: false,
		isUserBuiltin: false,
		isUnderDevelopment: false,
		engines: null!,
		targetPlatform: TargetPlatform.UNDEFINED,
		contributes: {},
		enabledApiProposals: undefined,
		preRelease: false,
	};
	const adapterManager = <IAdapterManager>{};

	test('inserts launch variables literally while resolving snippet variables and preserving choice/default syntax', () => {
		const contribution: IDebuggerContribution = {
			type: 'mock',
			configurationSnippets: [{
				label: 'Mock',
				body: {
					program: '${command:pickProgram}',
					choice: '${1|${workspaceFolder}/a,${workspaceFolder}/b|}',
					default: '${1:${workspaceFolder}/app}',
					combined: '${TM_FILENAME_BASE}-${workspaceFolder}',
					year: '${CURRENT_YEAR}'
				}
			}]
		};
		const debuggerInstance = new Debugger(adapterManager, contribution, extensionDescription, configurationService, textResourcePropertiesService, undefined!, undefined!, undefined!, undefined!, undefined!, new NullLogService());
		const body = debuggerInstance.configurationSnippets![0].body;
		const insertValue = (value: string): string => new SnippetParser().parse(value[0] === '^' ? value.slice(1) : JSON.stringify(value))
			.resolveVariables({ resolve: variable => variable.name === 'TM_FILENAME_BASE' ? 'launch' : variable.name === 'CURRENT_YEAR' ? '2026' : undefined })
			.toString();

		assert.deepStrictEqual({
			program: JSON.parse(insertValue(body.program)),
			choice: JSON.parse(insertValue(body.choice)),
			default: JSON.parse(insertValue(body.default)),
			combined: JSON.parse(insertValue(body.combined)),
			year: JSON.parse(insertValue(body.year))
		}, {
			program: '${command:pickProgram}',
			choice: '${workspaceFolder}/a',
			default: '${workspaceFolder}/app',
			combined: 'launch-${workspaceFolder}',
			year: '2026'
		});
	});
});
