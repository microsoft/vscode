/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ExtensionIdentifier, ExtensionIdentifierSet, IExtensionDescription, TargetPlatform } from '../../../../../platform/extensions/common/extensions.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { ExtensionMessageCollector, ExtensionPoint, IExtensionPointUser } from '../../../../services/extensions/common/extensionsRegistry.js';
import { ITaskService } from '../../../../contrib/tasks/common/taskService.js';
import { AdapterManager } from '../../browser/debugAdapterManager.js';
import { IDebugAdapter, IDebugAdapterFactory, IDebuggerContribution, IDebugSession } from '../../common/debug.js';
import { debuggersExtPoint } from '../../common/debugSchemas.js';

suite('Debug - AdapterManager', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const mutableDebuggersExtPoint = debuggersExtPoint as ExtensionPoint<IDebuggerContribution[]>;
	let adapterManager: AdapterManager;

	setup(() => {
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		instantiationService.stub(ITaskService, upcastPartial<ITaskService>({
			onDidChangeTaskConfig: Event.None,
			onDidChangeTaskProviders: Event.None,
			getKnownTasks: async () => [],
		}));
		adapterManager = disposables.add(instantiationService.createInstance(AdapterManager, {
			onDidNewSession: Event.None,
			configurationManager: () => undefined!
		}));
	});

	teardown(() => mutableDebuggersExtPoint.acceptUsers([]));

	test('rebuilds shared debugger types with unchanged contributors when an extension is updated', () => {
		const main = extension('test.main', '1.0.0', [{
			type: 'shared',
			label: 'Shared Debugger',
			configurationAttributes: { launch: { properties: { mainOption: { type: 'string' } } } }
		}]);
		const contributor = extension('test.contributor', '1.0.0', [{
			type: 'shared',
			configurationAttributes: { launch: { properties: { unchangedOption: { type: 'string' } } } }
		}]);
		const updatedContributor = extension('test.contributor', '2.0.0', [{
			type: 'shared',
			configurationAttributes: { launch: { properties: { updatedOption: { type: 'string' } } } }
		}]);

		mutableDebuggersExtPoint.acceptUsers([main, contributor]);
		mutableDebuggersExtPoint.acceptUsers([main, updatedContributor], new ExtensionIdentifierSet(['test.contributor']));

		const debuggerContribution = adapterManager.getDebugger('shared')!;
		const schema = debuggerContribution.getSchemaAttributes({ common: { properties: {} } })![0];

		assert.deepStrictEqual({
			mainExtension: debuggerContribution.getMainExtensionDescriptor().identifier.value,
			properties: ['mainOption', 'unchangedOption', 'updatedOption'].filter(name => Object.prototype.hasOwnProperty.call(schema.properties, name)),
		}, {
			mainExtension: 'test.main',
			properties: ['mainOption', 'unchangedOption', 'updatedOption'],
		});
	});

	test('keeps a debug type that another extension host registered in the meantime', () => {
		const adapter = upcastPartial<IDebugAdapter>({});
		const registration = adapterManager.registerDebugAdapterFactory(['a', 'b'], upcastPartial<IDebugAdapterFactory>({}));
		disposables.add(adapterManager.registerDebugAdapterFactory(['b'], upcastPartial<IDebugAdapterFactory>({ createDebugAdapter: () => adapter })));

		registration.dispose();

		const adapters = ['a', 'b'].map(type => adapterManager.createDebugAdapter(upcastPartial<IDebugSession>({ configuration: { type, request: 'launch', name: type } })));
		assert.deepStrictEqual(adapters, [undefined, adapter]);
	});

	function extension(id: string, version: string, debuggers: IDebuggerContribution[]): IExtensionPointUser<IDebuggerContribution[]> {
		const description: IExtensionDescription = {
			name: id,
			publisher: 'test',
			version,
			engines: { vscode: '^1.0.0' },
			identifier: new ExtensionIdentifier(id),
			extensionLocation: URI.file(`/${id}`),
			isBuiltin: false,
			isUnderDevelopment: false,
			isUserBuiltin: false,
			targetPlatform: TargetPlatform.UNDEFINED,
			extensionDependencies: [],
			enabledApiProposals: undefined,
			preRelease: false,
		};
		return {
			description,
			value: debuggers,
			collector: new ExtensionMessageCollector(() => { }, description, 'debuggers'),
		};
	}

});
