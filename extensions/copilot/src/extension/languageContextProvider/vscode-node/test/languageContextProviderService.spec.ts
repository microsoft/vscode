/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { Diagnostic, Range, type TextDocument } from 'vscode';
import { ConfigKey } from '../../../../platform/configuration/common/configurationService';
import { DefaultsOnlyConfigurationService } from '../../../../platform/configuration/common/defaultsOnlyConfigurationService';
import { InMemoryConfigurationService } from '../../../../platform/configuration/test/common/inMemoryConfigurationService';
import { Copilot } from '../../../../platform/inlineCompletions/common/api';
import { ProviderTarget } from '../../../../platform/languageContextProvider/common/languageContextProviderService';
import { ContextKind } from '../../../../platform/languageServer/common/languageContextService';
import { NullExperimentationService } from '../../../../platform/telemetry/common/nullExperimentationService';
import { AsyncIterUtils } from '../../../../util/common/asyncIterableUtils';
import { createTextDocumentData } from '../../../../util/common/test/shims/textDocument';
import { CancellationToken } from '../../../../util/vs/base/common/cancellation';
import { DisposableStore } from '../../../../util/vs/base/common/lifecycle';
import { URI } from '../../../../util/vs/base/common/uri';
import { VSCodeContextProviderApiV1 } from '../../../api/vscode/vscodeContextProviderApi';
import { LanguageContextProviderService } from '../languageContextProviderService';

vi.mock('vscode', async importOriginal => ({
	...await importOriginal<object>(),
	languages: {
		match: vi.fn((selector: string, document: TextDocument) => selector === document.languageId ? 10 : 0),
	},
}));

class TestExperimentationService extends NullExperimentationService {
	readonly treatments: Record<string, string> = {};

	override getTreatmentVariable<T extends boolean | number | string>(name: string): T | undefined {
		return this.treatments[name] as T | undefined;
	}
}

describe('LanguageContextProviderService - NES provider selection', () => {
	const store = new DisposableStore();
	const providersKey = ConfigKey.TeamInternal.InlineEditsXtabLanguageContextAdditionalProviderIds;
	const document = createTextDocumentData(URI.file('/test/file.py'), 'value', 'python').document;
	let configurationService: InMemoryConfigurationService;
	let experimentationService: TestExperimentationService;
	let service: LanguageContextProviderService;
	let api: VSCodeContextProviderApiV1;

	beforeEach(() => {
		configurationService = store.add(new InMemoryConfigurationService(store.add(new DefaultsOnlyConfigurationService())));
		experimentationService = new TestExperimentationService();
		service = store.add(new LanguageContextProviderService(configurationService, experimentationService));
		api = new VSCodeContextProviderApiV1(service);
	});

	afterEach(() => store.clear());

	function registerProvider(id: string, languageId = document.languageId) {
		const provider = {
			id,
			selector: languageId,
			resolver: {
				resolve: vi.fn(async () => [
					{ uri: document.uri.toString(), value: 'class Example {}' },
					{ name: 'runtime', value: 'test' },
				]),
				resolveOnTimeout: vi.fn(() => ({ name: 'fallback', value: id })),
			},
		} satisfies Copilot.ContextProvider<Copilot.SupportedContextItem>;
		const registration = store.add(api.registerContextProvider(provider));
		return { provider, registration };
	}

	function makeRequest(source: 'nes' | 'completion'): Copilot.ResolveRequest {
		return {
			completionId: 'test-completion',
			documentContext: {
				uri: document.uri.toString(),
				languageId: document.languageId,
				version: document.version,
				offset: 0,
			},
			activeExperiments: new Map(),
			timeBudget: 100,
			timeoutEnd: Date.now() + 100,
			source,
		};
	}

	test.each(['python', 'cpp', 'csharp', 'java'])('resolves external %s providers for NES', async languageId => {
		const { provider } = registerProvider(`test-${languageId}`, languageId);
		const languageDocument = createTextDocumentData(document.uri, 'value', languageId).document;
		await configurationService.setConfig(providersKey, provider.id);
		const request = makeRequest('nes');
		request.documentContext.languageId = languageId;

		const items = await AsyncIterUtils.toArray(service.getContextItems(languageDocument, request, CancellationToken.None));

		expect({
			completions: service.getContextProviders(languageDocument, ProviderTarget.Completions).map(provider => provider.id),
			items: items.map(item => item.kind === ContextKind.Snippet ? { ...item, uri: item.uri.toString() } : item),
		}).toEqual({
			completions: [provider.id],
			items: [
				{ kind: ContextKind.Snippet, priority: 0, uri: document.uri.toString(), value: 'class Example {}', additionalUris: undefined },
				{ kind: ContextKind.Trait, priority: 0, name: 'runtime', value: 'test' },
			],
		});
	});

	test('adds configured providers without replacing or duplicating existing NES registrations', async () => {
		const { provider: cpp } = registerProvider('ms-vscode.cpptools');
		const typescript: Copilot.ContextProvider<Copilot.Trait> = {
			id: 'typescript-ai-context-provider',
			selector: 'python',
			resolver: { resolve: async () => [] },
		};
		store.add(service.registerContextProvider(typescript, [ProviderTarget.Completions, ProviderTarget.NES]));
		const diagnostics: Copilot.ContextProvider<Copilot.Trait> = {
			id: 'diagnostics-context-provider',
			selector: 'python',
			resolver: { resolve: async () => [] },
		};
		store.add(service.registerContextProvider(diagnostics, [ProviderTarget.NES]));

		expect(service.getContextProviders(document, ProviderTarget.NES).map(provider => provider.id))
			.toEqual([typescript.id, diagnostics.id]);
		await configurationService.setConfig(providersKey, `${cpp.id},${diagnostics.id}`);
		expect(service.getContextProviders(document, ProviderTarget.NES).map(provider => provider.id))
			.toEqual([cpp.id, typescript.id, diagnostics.id]);
	});

	test('filters both resolution paths without changing completion eligibility', async () => {
		const { provider: enabled } = registerProvider('enabled');
		const { provider: disabled } = registerProvider('disabled');
		await configurationService.setConfig(providersKey, ' enabled, , ');

		await AsyncIterUtils.toArray(service.getContextItems(document, makeRequest('nes'), CancellationToken.None));
		const fallback = service.getContextItemsOnTimeout(document, makeRequest('nes'));

		expect({
			fallback,
			completions: service.getContextProviders(document, ProviderTarget.Completions).map(provider => provider.id),
			disabledResolveCalls: disabled.resolver.resolve.mock.calls,
			disabledFallbackCalls: disabled.resolver.resolveOnTimeout.mock.calls,
		}).toEqual({
			fallback: [{ kind: ContextKind.Trait, priority: 0, name: 'fallback', value: enabled.id }],
			completions: [enabled.id, disabled.id],
			disabledResolveCalls: [],
			disabledFallbackCalls: [],
		});
	});

	test('preserves diagnostic bags from additional providers during resolution and timeout fallback', async () => {
		const bag: Copilot.DiagnosticBag = {
			uri: document.uri,
			values: [new Diagnostic(new Range(0, 0, 0, 5), 'Undefined variable')],
			importance: 80,
		};
		store.add(api.registerContextProvider({
			id: 'external-diagnostics',
			selector: document.languageId,
			resolver: { resolve: async () => bag, resolveOnTimeout: () => bag },
		}));
		await configurationService.setConfig(providersKey, 'external-diagnostics');
		const request = makeRequest('nes');
		const expected = [{ kind: ContextKind.DiagnosticBag, uri: bag.uri, values: bag.values, priority: 0.8 }];

		expect(await AsyncIterUtils.toArray(service.getContextItems(document, request, CancellationToken.None))).toEqual(expected);
		expect(service.getContextItemsOnTimeout(document, request)).toEqual(expected);
	});

	test('uses exact IDs without wildcard expansion and respects document matching and disposal', async () => {
		const { provider, registration } = registerProvider('external-provider');
		registerProvider('other-language', 'java');
		await configurationService.setConfig(providersKey, '*');
		expect(service.getContextProviders(document, ProviderTarget.NES)).toEqual([]);
		await configurationService.setConfig(providersKey, `${provider.id},other-language`);
		expect(service.getContextProviders(document, ProviderTarget.NES).map(provider => provider.id)).toEqual([provider.id]);

		registration.dispose();
		expect({
			nes: service.getContextProviders(document, ProviderTarget.NES),
			completions: service.getContextProviders(document, ProviderTarget.Completions),
		}).toEqual({ nes: [], completions: [] });
	});

	test('reads NES experiments independently and lets local configuration take precedence', async () => {
		const { provider: nes } = registerProvider('nes-provider');
		registerProvider('completion-provider');
		experimentationService.treatments.copilotcontextproviders = '*';
		experimentationService.treatments['config.github.copilot.chat.contextprovider.python'] = '{"id":"completion-provider"}';
		experimentationService.treatments[`config.${providersKey.fullyQualifiedId}`] = nes.id;
		expect(service.getContextProviders(document, ProviderTarget.NES).map(provider => provider.id)).toEqual([nes.id]);

		await configurationService.setConfig(providersKey, '');
		expect(service.getContextProviders(document, ProviderTarget.NES)).toEqual([]);
	});
});
