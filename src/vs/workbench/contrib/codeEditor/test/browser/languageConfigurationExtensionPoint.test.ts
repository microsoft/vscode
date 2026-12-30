/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { Emitter } from '../../../../../base/common/event.js';
import { combinedDisposable, IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ILanguageService } from '../../../../../editor/common/languages/language.js';
import { LanguageConfiguration } from '../../../../../editor/common/languages/languageConfiguration.js';
import { LanguageConfigurationService } from '../../../../../editor/common/languages/languageConfigurationRegistry.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IExtensionResourceLoaderService } from '../../../../../platform/extensionResourceLoader/common/extensionResourceLoader.js';
import { IExtensionService } from '../../../../services/extensions/common/extensions.js';
import { LanguageConfigurationFileHandler } from '../../common/languageConfigurationExtensionPoint.js';

suite('LanguageConfigurationFileHandler', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const languageId = 'testLanguage';
	const builtinFile = URI.file('/builtin/language-configuration.json');
	const extensionFile = URI.file('/extension/language-configuration.json');

	class CountingLanguageConfigurationService extends LanguageConfigurationService {
		registrations = 0;

		override register(languageId: string, configuration: LanguageConfiguration, priority?: number): IDisposable {
			this.registrations++;
			return combinedDisposable(super.register(languageId, configuration, priority), toDisposable(() => this.registrations--));
		}
	}

	function setup(readExtensionResource: (uri: URI) => Promise<string>) {
		const onDidRequestBasicLanguageFeatures = store.add(new Emitter<string>());
		const onDidChange = store.add(new Emitter<void>());
		let files: URI[] = [];
		const languageService = new class extends mock<ILanguageService>() {
			override onDidRequestBasicLanguageFeatures = onDidRequestBasicLanguageFeatures.event;
			override onDidChange = onDidChange.event;
			override getConfigurationFiles() { return files; }
			override isRegisteredLanguageId() { return true; }
		};
		const extensionResourceLoaderService = new class extends mock<IExtensionResourceLoaderService>() {
			override readExtensionResource(uri: URI) { return readExtensionResource(uri); }
		};
		const extensionService = new class extends mock<IExtensionService>() {
			override async whenInstalledExtensionsRegistered() { return true; }
		};
		const languageConfigurationService = store.add(new CountingLanguageConfigurationService(new TestConfigurationService(), languageService));
		store.add(new LanguageConfigurationFileHandler(languageService, extensionResourceLoaderService, extensionService, languageConfigurationService));
		return {
			languageConfigurationService,
			requestLanguage: async () => {
				onDidRequestBasicLanguageFeatures.fire(languageId);
				await timeout(0);
			},
			setFiles: async (newFiles: URI[]) => {
				files = newFiles;
				onDidChange.fire();
				await timeout(0);
			}
		};
	}

	test('removes the previous configurations when the configuration files change', async () => {
		const { languageConfigurationService, requestLanguage, setFiles } = setup(async uri => JSON.stringify(uri.path === builtinFile.path
			? { comments: { lineComment: '//' } }
			: { brackets: [['<<', '>>']] }));
		const getState = () => {
			const { comments, underlyingConfig } = languageConfigurationService.getLanguageConfiguration(languageId);
			return {
				registrations: languageConfigurationService.registrations,
				lineComment: comments?.lineCommentToken,
				brackets: underlyingConfig.brackets
			};
		};

		await setFiles([builtinFile]);
		await requestLanguage();
		const states = [getState()];
		for (let i = 0; i < 2; i++) {
			await setFiles([builtinFile, extensionFile]); // enable the extension
			states.push(getState());
			await setFiles([builtinFile]); // disable the extension
			states.push(getState());
		}
		await setFiles([]);
		states.push(getState());

		const disabled = { registrations: 1, lineComment: '//', brackets: undefined };
		const enabled = { registrations: 2, lineComment: '//', brackets: [['<<', '>>']] };
		assert.deepStrictEqual(states, [disabled, enabled, disabled, enabled, disabled, { registrations: 0, lineComment: undefined, brackets: undefined }]);
	});

	test('ignores configurations that finish loading after the configuration files have changed', async () => {
		const extensionContents = new DeferredPromise<string>();
		const { languageConfigurationService, requestLanguage, setFiles } = setup(async uri => uri.path === builtinFile.path
			? JSON.stringify({ comments: { lineComment: '//' } })
			: extensionContents.p);

		await setFiles([extensionFile]);
		await requestLanguage();
		await setFiles([builtinFile]);
		await extensionContents.complete(JSON.stringify({ comments: { lineComment: '#' } }));
		await timeout(0);

		assert.deepStrictEqual({
			registrations: languageConfigurationService.registrations,
			lineComment: languageConfigurationService.getLanguageConfiguration(languageId).comments?.lineCommentToken
		}, { registrations: 1, lineComment: '//' });
	});
});
