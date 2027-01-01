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
		const handler = store.add(new LanguageConfigurationFileHandler(languageService, extensionResourceLoaderService, extensionService, languageConfigurationService));
		onDidRequestBasicLanguageFeatures.fire(languageId);
		return {
			handler,
			getState: () => {
				const { comments, underlyingConfig } = languageConfigurationService.getLanguageConfiguration(languageId);
				return {
					registrations: languageConfigurationService.registrations,
					lineComment: comments?.lineCommentToken,
					brackets: underlyingConfig.brackets
				};
			},
			setFiles: async (newFiles: URI[]) => {
				files = newFiles;
				onDidChange.fire();
				await timeout(0); // the handler only awaits promises, so it has finished when the timer fires
			}
		};
	}

	test('replaces the previous configurations when the configuration files change', async () => {
		const { getState, setFiles } = setup(async uri => JSON.stringify(uri.path === builtinFile.path
			? { comments: { lineComment: '//' } }
			: { brackets: [['<<', '>>']] }));

		const states: ReturnType<typeof getState>[] = [];
		for (const files of [[builtinFile], [builtinFile, extensionFile], [builtinFile], []]) {
			await setFiles(files);
			states.push(getState());
		}

		assert.deepStrictEqual(states, [
			{ registrations: 1, lineComment: '//', brackets: undefined },
			{ registrations: 2, lineComment: '//', brackets: [['<<', '>>']] }, // the extension is enabled
			{ registrations: 1, lineComment: '//', brackets: undefined }, // the extension is disabled
			{ registrations: 0, lineComment: undefined, brackets: undefined }
		]);
	});

	test('keeps the previous configuration during loading and ignores an outdated result', async () => {
		const extensionContents = new DeferredPromise<string>();
		const { getState, setFiles } = setup(async uri => uri.path === builtinFile.path
			? JSON.stringify({ comments: { lineComment: '//' } })
			: extensionContents.p);

		await setFiles([builtinFile]);
		await setFiles([extensionFile]);
		const stateDuringLoading = getState();
		await setFiles([builtinFile]);
		await extensionContents.complete(JSON.stringify({ comments: { lineComment: '#' } }));
		await timeout(0);

		const expected = { registrations: 1, lineComment: '//', brackets: undefined };
		assert.deepStrictEqual([stateDuringLoading, getState()], [expected, expected]);
	});

	test('ignores an outdated result when the same configuration files are loaded again', async () => {
		const reads: DeferredPromise<string>[] = [];
		const { getState, setFiles } = setup(() => {
			const read = new DeferredPromise<string>();
			reads.push(read);
			return read.p;
		});

		await setFiles([builtinFile]);
		await setFiles([]);
		await setFiles([builtinFile]);
		await reads[1].complete(JSON.stringify({ comments: { lineComment: '//' } }));
		await timeout(0);
		await reads[0].complete(JSON.stringify({ comments: { lineComment: '#' } }));
		await timeout(0);

		assert.deepStrictEqual({ reads: reads.length, ...getState() }, { reads: 2, registrations: 1, lineComment: '//', brackets: undefined });
	});

	test('ignores a result that arrives after disposal', async () => {
		const contents = new DeferredPromise<string>();
		const { getState, handler, setFiles } = setup(() => contents.p);

		await setFiles([builtinFile]);
		handler.dispose();
		await contents.complete(JSON.stringify({ comments: { lineComment: '//' } }));
		await timeout(0);

		assert.deepStrictEqual(getState(), { registrations: 0, lineComment: undefined, brackets: undefined });
	});
});
