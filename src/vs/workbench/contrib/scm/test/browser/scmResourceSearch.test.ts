/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $, getWindow } from '../../../../../base/browser/dom.js';
import { HoverStyle, IDelayedHoverOptions } from '../../../../../base/browser/ui/hover/hover.js';
import { Event, Emitter } from '../../../../../base/common/event.js';
import { Disposable, IDisposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IRange, Range } from '../../../../../editor/common/core/range.js';
import { FindMatch, ITextModel } from '../../../../../editor/common/model.js';
import { IModelContentChangedEvent } from '../../../../../editor/common/textModelEvents.js';
import { IModelService } from '../../../../../editor/common/services/model.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { IReadTextFileOptions, ITextFileContent, ITextFileService, TextFileOperationError, TextFileOperationResult } from '../../../../services/textfile/common/textfiles.js';
import { ensureResourceSearchClearedBeforeCommit, isSCMCommitCommand, SCMResourceSearchMode, SCMResourceSearchModel, SCMResourceSearchWidget } from '../../browser/scmResourceSearch.js';
import { ISCMProvider, ISCMRepository, ISCMResource, ISCMResourceGroup, ISCMService } from '../../common/scm.js';

suite('SCM resource search', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createRepository(uris: URI[]) {
		const groups: ISCMResourceGroup[] = [];
		const provider = new class extends mock<ISCMProvider>() {
			override readonly id = 'git-1';
			override readonly groups = groups;
		};
		const resources: ISCMResource[] = [];
		const group = new class extends mock<ISCMResourceGroup>() {
			override readonly provider = provider;
			override readonly resources = resources;
		};
		for (const uri of uris) {
			resources.push(new class extends mock<ISCMResource>() {
				override readonly sourceUri = uri;
				override readonly resourceGroup = group;
			});
		}
		groups.push(group);
		const repository = new class extends mock<ISCMRepository>() {
			override readonly id = 'repo-1';
			override readonly provider = provider;
		};
		return { provider, group, resources, repository };
	}

	function createServices(options: {
		files?: Map<string, string>;
		binaryFiles?: Set<string>;
		models?: Map<string, string>;
		onDidRemoveRepository?: Event<ISCMRepository>;
	} = {}) {
		const readCalls: Array<{ resource: URI; options: IReadTextFileOptions | undefined }> = [];
		const textFileService = new class extends mock<ITextFileService>() {
			override async read(resource: URI, readOptions?: IReadTextFileOptions): Promise<ITextFileContent> {
				readCalls.push({ resource, options: readOptions });
				const key = resource.toString();
				if (options.binaryFiles?.has(key)) {
					throw new TextFileOperationError('File is binary', TextFileOperationResult.FILE_IS_BINARY, readOptions);
				}
				const content = options.files?.get(key);
				if (content === undefined) {
					throw new Error(`File not found: ${key}`);
				}
				return {
					resource,
					value: content,
					encoding: 'utf8',
					name: resource.path.split('/').pop() ?? '',
					mtime: 0,
					ctime: 0,
					etag: '',
					size: content.length,
					readonly: false,
					locked: false,
					executable: false
				};
			}
		};

		const onModelAdded = store.add(new Emitter<ITextModel>());
		const onModelRemoved = store.add(new Emitter<ITextModel>());
		const modelInstances = new Map<string, { model: ITextModel; setText(text: string): void; contentListenerCount(): number }>();

		const createMockModel = (resource: URI, initialText: string) => {
			let text = initialText;
			let listenerCount = 0;
			const onDidChangeContentEmitter = store.add(new Emitter<IModelContentChangedEvent>({
				onDidAddFirstListener: () => { },
				onDidRemoveLastListener: () => { }
			}));
			const onDidChangeContent = (listener: (e: IModelContentChangedEvent) => void): IDisposable => {
				listenerCount++;
				const disposable = onDidChangeContentEmitter.event(listener);
				return {
					dispose: () => {
						listenerCount--;
						disposable.dispose();
					}
				};
			};
			const model = new class extends mock<ITextModel>() {
				override readonly uri = resource;
				override onDidChangeContent(listener: (e: IModelContentChangedEvent) => void): IDisposable {
					return onDidChangeContent(listener);
				}
				override getLineContent(lineNumber: number): string {
					return text.split(/\r\n|\r|\n/)[lineNumber - 1] ?? '';
				}
				override getLineMaxColumn(lineNumber: number): number {
					return (text.split(/\r\n|\r|\n/)[lineNumber - 1]?.length ?? 0) + 1;
				}
				override findMatches(searchString: string, _searchScopeOrOnlyEditableRange: boolean | IRange | IRange[], _isRegex: boolean, _matchCase: boolean, _wordSeparators: string | null, _captureMatches: boolean, limitResultCount?: number): FindMatch[] {
					const lines = text.split(/\r\n|\r|\n/);
					const result: FindMatch[] = [];
					const lowerQuery = searchString.toLowerCase();
					const limit = limitResultCount ?? Infinity;
					for (let i = 0; i < lines.length && result.length < limit; i++) {
						const line = lines[i];
						const lowerLine = line.toLowerCase();
						let from = 0;
						while (result.length < limit) {
							const idx = lowerLine.indexOf(lowerQuery, from);
							if (idx === -1) {
								break;
							}
							result.push(new FindMatch(
								new Range(i + 1, idx + 1, i + 1, idx + searchString.length + 1),
								null
							));
							from = idx + Math.max(1, lowerQuery.length);
						}
					}
					return result;
				}
			};
			const entry = {
				model,
				contentListenerCount: () => listenerCount,
				setText(nextText: string) {
					text = nextText;
					onDidChangeContentEmitter.fire(undefined!);
				}
			};
			modelInstances.set(resource.toString(), entry);
			return entry;
		};

		if (options.models) {
			for (const [key, text] of options.models) {
				createMockModel(URI.parse(key), text);
			}
		}

		const modelService = new class extends mock<IModelService>() {
			override readonly onModelAdded = onModelAdded.event;
			override readonly onModelRemoved = onModelRemoved.event;
			override getModel(resource: URI): ITextModel | null {
				return modelInstances.get(resource.toString())?.model ?? null;
			}
		};

		const labelService = new class extends mock<ILabelService>() {
			override getUriLabel(resource: URI): string {
				return resource.path.replace(/^\/repo\//, '');
			}
		};

		const scmService = new class extends mock<ISCMService>() {
			override readonly onDidRemoveRepository = options.onDidRemoveRepository ?? Event.None;
		};

		const addModel = (resource: URI, text: string) => {
			const entry = createMockModel(resource, text);
			onModelAdded.fire(entry.model);
			return entry;
		};

		const removeModel = (resource: URI) => {
			const key = resource.toString();
			const entry = modelInstances.get(key);
			if (entry) {
				modelInstances.delete(key);
				onModelRemoved.fire(entry.model);
			}
		};

		const getModelEntry = (resource: URI) => modelInstances.get(resource.toString());

		return { textFileService, readCalls, modelService, labelService, scmService, addModel, removeModel, getModelEntry };
	}

	test('defaults to Path mode and filters by file name, folder name, and partial path', () => {
		const { repository, provider, group, resources } = createRepository([
			URI.file('/repo/src/components/Header.tsx'),
			URI.file('/repo/src/utils/dateHelper.ts'),
			URI.file('/repo/docs/README.md'),
		]);
		const services = createServices();
		const model = store.add(new SCMResourceSearchModel(services.textFileService, services.modelService, services.labelService, services.scmService));

		assert.strictEqual(model.getState(provider).mode, SCMResourceSearchMode.Path);
		assert.strictEqual(model.isFiltering(provider), false);
		assert.strictEqual(model.getMatchingResourceCount(group), 3);

		// Filter by file name (case-insensitive)
		model.setQuery(repository, 'header');
		assert.deepStrictEqual(resources.filter(r => model.matchesResource(r)).map(r => r.sourceUri.path), ['/repo/src/components/Header.tsx']);
		assert.strictEqual(model.getMatchingResourceCount(group), 1);

		// Filter by folder name
		model.setQuery(repository, 'UTILS');
		assert.deepStrictEqual(resources.filter(r => model.matchesResource(r)).map(r => r.sourceUri.path), ['/repo/src/utils/dateHelper.ts']);

		// Filter by partial path with backslashes normalized
		model.setQuery(repository, 'src\\components\\h');
		assert.deepStrictEqual(resources.filter(r => model.matchesResource(r)).map(r => r.sourceUri.path), ['/repo/src/components/Header.tsx']);

		// Clear query restores all
		model.setQuery(repository, '   ');
		assert.strictEqual(model.isFiltering(provider), false);
		assert.strictEqual(model.getMatchingResourceCount(group), 3);
	});

	test('searches only changed files in Content mode, prefers open models, and skips binary/missing files', async () => {
		const openUri = URI.file('/repo/src/open.ts');
		const diskUri = URI.file('/repo/src/disk.ts');
		const binaryUri = URI.file('/repo/assets/logo.bin');
		const missingUri = URI.file('/repo/src/deleted.ts');
		const unchangedUri = URI.file('/repo/src/unchanged.ts');

		const { repository, provider, group, resources } = createRepository([openUri, diskUri, binaryUri, missingUri]);
		const services = createServices({
			models: new Map([[openUri.toString(), 'const unsavedNeedle = true;']]),
			files: new Map([
				[diskUri.toString(), 'export function findNeedle() {}'],
				[unchangedUri.toString(), 'needle in unchanged file'],
			]),
			binaryFiles: new Set([binaryUri.toString()]),
		});

		const model = store.add(new SCMResourceSearchModel(services.textFileService, services.modelService, services.labelService, services.scmService));
		model.setQuery(repository, 'needle');

		const filterUpdated = new Promise<void>(resolve => {
			store.add(model.onDidChangeFilter(p => {
				if (p === provider) {
					resolve();
				}
			}));
		});

		model.setMode(repository, SCMResourceSearchMode.Content);
		await filterUpdated;

		assert.deepStrictEqual(
			resources.filter(r => model.matchesResource(r)).map(r => r.sourceUri.path),
			['/repo/src/open.ts', '/repo/src/disk.ts']
		);
		assert.strictEqual(model.getMatchingResourceCount(group), 2);
		assert.strictEqual(model.hasResourceMatches(resources[0]), true);
		assert.strictEqual(model.hasResourceMatches(resources[1]), true);
		assert.strictEqual(model.hasResourceMatches(resources[2]), false);

		// Closed files are read through ITextFileService with acceptTextOnly and size limit
		assert.ok(services.readCalls.length > 0);
		for (const call of services.readCalls) {
			assert.strictEqual(call.options?.acceptTextOnly, true);
			assert.strictEqual(call.options?.limits?.size, 5 * 1024 * 1024);
		}
	});

	test('returns line-level match preview rows in order, truncates long leading prefixes, and clears on Path switch or empty query', async () => {
		const openUri = URI.file('/repo/src/open.ts');
		const diskUri = URI.file('/repo/src/disk.ts');
		const { repository, provider, resources } = createRepository([openUri, diskUri]);
		const services = createServices({
			models: new Map([[openUri.toString(), '    const first = needle + needle;\nconst second = 1;\n    return needle;']]),
			files: new Map([[diskUri.toString(), 'const prefixTextThatIsVeryLongBeforeTheTarget = needle + "end";\nsecond line with Needle']])
		});

		const model = store.add(new SCMResourceSearchModel(services.textFileService, services.modelService, services.labelService, services.scmService));
		model.setQuery(repository, 'needle');

		const filterUpdated = new Promise<void>(resolve => {
			store.add(model.onDidChangeFilter(p => {
				if (p === provider) {
					resolve();
				}
			}));
		});

		model.setMode(repository, SCMResourceSearchMode.Content);
		await filterUpdated;

		// Open model matches (2 on line 1, 1 on line 3)
		const openMatches = model.getResourceMatchElements(resources[0]);
		assert.strictEqual(openMatches.length, 3);
		assert.deepStrictEqual(
			openMatches.map(m => ({ line: m.lineNumber, start: m.startColumn, end: m.endColumn, match: m.previewMatch, order: m.order })),
			[
				{ line: 1, start: 19, end: 25, match: 'needle', order: 0 },
				{ line: 1, start: 28, end: 34, match: 'needle', order: 1 },
				{ line: 3, start: 12, end: 18, match: 'needle', order: 2 },
			]
		);
		assert.strictEqual(openMatches[0].previewBefore, 'const first = ');
		assert.strictEqual(openMatches[0].previewAfter, ' + needle;');

		// Disk file matches (truncates long prefix with '…' and preserves exact match text case)
		const diskMatches = model.getResourceMatchElements(resources[1]);
		assert.strictEqual(diskMatches.length, 2);
		assert.ok(diskMatches[0].previewBefore.startsWith('…'));
		assert.strictEqual(diskMatches[0].previewMatch, 'needle');
		assert.strictEqual(diskMatches[0].previewAfter, ' + "end";');
		assert.strictEqual(diskMatches[1].lineNumber, 2);
		assert.strictEqual(diskMatches[1].previewMatch, 'Needle');

		// Switching back to Path clears match rows
		model.setMode(repository, SCMResourceSearchMode.Path);
		assert.strictEqual(model.hasResourceMatches(resources[0]), false);
		assert.deepStrictEqual(model.getResourceMatchElements(resources[0]), []);
		assert.strictEqual(model.hasAnyActiveContentSearch(), false);
	});

	test('resets mode to default Path on hide when empty, and preserves both value and mode when non-empty', () => {
		const { repository, provider } = createRepository([URI.file('/repo/src/index.ts')]);
		const services = createServices();
		const model = store.add(new SCMResourceSearchModel(services.textFileService, services.modelService, services.labelService, services.scmService));

		// Case 1: Empty field resets mode to Path when view hides
		model.setMode(repository, SCMResourceSearchMode.Content);
		assert.strictEqual(model.getState(provider).mode, SCMResourceSearchMode.Content);
		model.onDidHideView();
		assert.strictEqual(model.getState(provider).mode, SCMResourceSearchMode.Path);
		assert.strictEqual(model.getState(provider).value, '');

		// Case 2: Non-empty field keeps both mode and value when view hides
		model.setQuery(repository, 'hello');
		model.setMode(repository, SCMResourceSearchMode.Content);
		model.onDidHideView();
		assert.strictEqual(model.getState(provider).mode, SCMResourceSearchMode.Content);
		assert.strictEqual(model.getState(provider).value, 'hello');
	});

	test('cleans up repository state when removed from SCM service', () => {
		const onDidRemoveRepository = store.add(new Emitter<ISCMRepository>());
		const { repository, provider } = createRepository([URI.file('/repo/a.ts')]);
		const services = createServices({ onDidRemoveRepository: onDidRemoveRepository.event });
		const model = store.add(new SCMResourceSearchModel(services.textFileService, services.modelService, services.labelService, services.scmService));

		model.setQuery(repository, 'foo');
		model.setMode(repository, SCMResourceSearchMode.Content);
		onDidRemoveRepository.fire(repository);

		assert.deepStrictEqual(model.getState(provider), {
			value: '',
			mode: SCMResourceSearchMode.Path,
			isSearching: false
		});
	});

	test('widget renders two distinct icon-only radio buttons, hover tooltips, dynamic placeholders, and liquid animation classes', () => {
		const { repository } = createRepository([URI.file('/repo/src/app.ts')]);
		const services = createServices();
		const model = store.add(new SCMResourceSearchModel(services.textFileService, services.modelService, services.labelService, services.scmService));

		const hovers: Array<{ target: HTMLElement; content: unknown; style: HoverStyle | undefined }> = [];
		const hoverService = new class extends mock<IHoverService>() {
			override setupDelayedHover(target: HTMLElement, hoverOptions: (() => IDelayedHoverOptions) | IDelayedHoverOptions): IDisposable {
				const resolved = typeof hoverOptions === 'function' ? hoverOptions() : hoverOptions;
				hovers.push({ target, content: resolved.content, style: resolved.style });
				return Disposable.None;
			}
		};

		const host = $('.scm-search');
		const body = getWindow(host).document.body;
		body.appendChild(host);
		store.add({ dispose: () => host.remove() });

		const widget = store.add(new SCMResourceSearchWidget(host, model, hoverService));
		widget.setRepository(repository);

		const input = host.querySelector<HTMLInputElement>('input.scm-search-input')!;
		const clearBtn = host.querySelector<HTMLButtonElement>('button.scm-search-clear-button')!;
		const modeSwitch = host.querySelector<HTMLElement>('.scm-search-mode-switch')!;
		const pathBtn = host.querySelector<HTMLButtonElement>('button.scm-search-mode-path')!;
		const contentBtn = host.querySelector<HTMLButtonElement>('button.scm-search-mode-content')!;

		const pathIconClass = pathBtn.querySelector('.codicon')!.className;
		const contentIconClass = contentBtn.querySelector('.codicon')!.className;
		assert.notStrictEqual(pathIconClass, contentIconClass);

		// Hover titles registered for clear button and both mode buttons
		assert.strictEqual(hovers.length, 3);
		assert.strictEqual(hovers[0].target, clearBtn);
		assert.strictEqual(hovers[1].target, pathBtn);
		assert.strictEqual(hovers[2].target, contentBtn);
		assert.strictEqual(hovers[0].style, HoverStyle.Pointer);
		assert.strictEqual(hovers[1].style, HoverStyle.Pointer);
		assert.strictEqual(hovers[2].style, HoverStyle.Pointer);
		assert.ok(String(hovers[0].content).length > 0);
		assert.ok(String(hovers[1].content).length > 0);
		assert.ok(String(hovers[2].content).length > 0);

		// Default Path mode state & placeholder
		const pathPlaceholder = input.placeholder;
		assert.strictEqual(pathBtn.getAttribute('aria-checked'), 'true');
		assert.strictEqual(contentBtn.getAttribute('aria-checked'), 'false');
		assert.ok(modeSwitch.classList.contains('mode-path'));

		// Switch to Content mode triggers right liquid animation & changes placeholder
		contentBtn.click();
		assert.strictEqual(pathBtn.getAttribute('aria-checked'), 'false');
		assert.strictEqual(contentBtn.getAttribute('aria-checked'), 'true');
		assert.ok(modeSwitch.classList.contains('mode-content'));
		assert.ok(modeSwitch.classList.contains('animate-right'));
		assert.notStrictEqual(input.placeholder, pathPlaceholder);

		// Switch back to Path mode triggers left liquid animation & restores placeholder
		pathBtn.click();
		assert.strictEqual(pathBtn.getAttribute('aria-checked'), 'true');
		assert.strictEqual(contentBtn.getAttribute('aria-checked'), 'false');
		assert.ok(modeSwitch.classList.contains('mode-path'));
		assert.ok(modeSwitch.classList.contains('animate-left'));
		assert.strictEqual(input.placeholder, pathPlaceholder);
	});

	test('clear button shows only when search field is non-empty and clears input and model state', () => {
		const { provider, repository } = createRepository([URI.file('/repo/src/app.ts')]);
		const services = createServices();
		const model = store.add(new SCMResourceSearchModel(services.textFileService, services.modelService, services.labelService, services.scmService));
		const hoverService = new class extends mock<IHoverService>() {
			override setupDelayedHover(): IDisposable {
				return Disposable.None;
			}
		};

		const host = $('.scm-search');
		const body = getWindow(host).document.body;
		body.appendChild(host);
		store.add({ dispose: () => host.remove() });

		const widget = store.add(new SCMResourceSearchWidget(host, model, hoverService));
		widget.setRepository(repository);

		const input = host.querySelector<HTMLInputElement>('input.scm-search-input')!;
		const clearBtn = host.querySelector<HTMLButtonElement>('button.scm-search-clear-button')!;

		// Hidden initially when empty
		assert.ok(clearBtn.classList.contains('hidden'));

		// Shown when typing non-empty text
		input.value = 'app';
		input.dispatchEvent(new (getWindow(host).Event)('input'));
		assert.ok(!clearBtn.classList.contains('hidden'));
		assert.strictEqual(model.getState(provider).value, 'app');

		// Clicking clear button clears input, resets model state, hides button, and keeps focus on input
		clearBtn.click();
		assert.strictEqual(input.value, '');
		assert.strictEqual(model.getState(provider).value, '');
		assert.ok(clearBtn.classList.contains('hidden'));
		assert.strictEqual(getWindow(host).document.activeElement, input);

		// Also shown for whitespace-only input
		input.value = '   ';
		input.dispatchEvent(new (getWindow(host).Event)('input'));
		assert.ok(!clearBtn.classList.contains('hidden'));
		assert.strictEqual(model.getState(provider).value, '   ');

		clearBtn.click();
		assert.strictEqual(input.value, '');
		assert.ok(clearBtn.classList.contains('hidden'));
	});

	test('hasSearchQuery reflects non-empty query state', () => {
		const { provider, repository } = createRepository([URI.file('/repo/src/app.ts')]);
		const services = createServices();
		const model = store.add(new SCMResourceSearchModel(services.textFileService, services.modelService, services.labelService, services.scmService));

		assert.strictEqual(model.hasSearchQuery(provider), false);

		model.setQuery(repository, 'app');
		assert.strictEqual(model.hasSearchQuery(provider), true);

		model.setQuery(repository, '   ');
		assert.strictEqual(model.hasSearchQuery(provider), true);

		model.setQuery(repository, '');
		assert.strictEqual(model.hasSearchQuery(provider), false);
	});

	test('isSCMCommitCommand identifies commit commands accurately', () => {
		const customProvider = new class extends mock<ISCMProvider>() {
			override readonly id = 'custom-1';
			override readonly acceptInputCommand = { id: 'custom.commitAction', title: 'Commit' };
		};
		const customRepository = new class extends mock<ISCMRepository>() {
			override readonly id = 'repo-custom';
			override readonly provider = customProvider;
		};

		assert.strictEqual(isSCMCommitCommand('git.commit'), true);
		assert.strictEqual(isSCMCommitCommand('git.commitAmend'), true);
		assert.strictEqual(isSCMCommitCommand('git.commitStaged'), true);
		assert.strictEqual(isSCMCommitCommand('custom.commitAction', customRepository), true);

		assert.strictEqual(isSCMCommitCommand('git.publish'), false);
		assert.strictEqual(isSCMCommitCommand('git.sync'), false);
		assert.strictEqual(isSCMCommitCommand('git.commitMessageAccept'), false);
		assert.strictEqual(isSCMCommitCommand('git.commitMessageDiscard'), false);
	});

	test('ensureResourceSearchClearedBeforeCommit warns and blocks commit only when search field is non-empty', async () => {
		const { repository } = createRepository([URI.file('/repo/src/app.ts')]);
		const services = createServices();
		const model = store.add(new SCMResourceSearchModel(services.textFileService, services.modelService, services.labelService, services.scmService));

		const warnings: Array<{ message: string; detail?: string }> = [];
		const dialogService = new class extends mock<IDialogService>() {
			override async warn(message: string, detail?: string): Promise<void> {
				warnings.push({ message, detail });
			}
		};

		// Empty search field -> allows commit without warning
		assert.strictEqual(await ensureResourceSearchClearedBeforeCommit(repository, model, dialogService), true);
		assert.strictEqual(warnings.length, 0);

		// Non-empty search field -> warns and blocks commit
		model.setQuery(repository, 'app');
		assert.strictEqual(await ensureResourceSearchClearedBeforeCommit(repository, model, dialogService), false);
		assert.strictEqual(warnings.length, 1);
		assert.ok(warnings[0].message.toLowerCase().includes('clear'));

		// After clearing search field -> allows commit without further warning
		model.setQuery(repository, '');
		assert.strictEqual(await ensureResourceSearchClearedBeforeCommit(repository, model, dialogService), true);
		assert.strictEqual(warnings.length, 1);
	});

	test('refreshes active Content search when open models change or are opened, and disposes listeners when cleared or switched', async () => {
		const openUri = URI.file('/repo/src/open.ts');
		const laterUri = URI.file('/repo/src/later.ts');
		const { repository, provider, resources } = createRepository([openUri, laterUri]);
		const services = createServices({
			models: new Map([[openUri.toString(), 'const initial = true;']]),
			files: new Map([[laterUri.toString(), 'const onDisk = true;']])
		});

		const model = store.add(new SCMResourceSearchModel(services.textFileService, services.modelService, services.labelService, services.scmService));
		const waitForFilter = () => new Promise<void>(resolve => {
			const listener = model.onDidChangeFilter(p => {
				if (p === provider) {
					listener.dispose();
					resolve();
				}
			});
		});

		model.setQuery(repository, 'needle');
		const firstDone = waitForFilter();
		model.setMode(repository, SCMResourceSearchMode.Content);
		await firstDone;

		assert.strictEqual(model.hasResourceMatches(resources[0]), false);
		assert.strictEqual(model.hasResourceMatches(resources[1]), false);
		assert.strictEqual(services.getModelEntry(openUri)?.contentListenerCount(), 1);

		// Editing the open model refreshes active content search
		const editDone = waitForFilter();
		services.getModelEntry(openUri)!.setText('const needle = 42;');
		await editDone;

		assert.strictEqual(model.hasResourceMatches(resources[0]), true);
		assert.strictEqual(model.getResourceMatchElements(resources[0]).length, 1);

		// Opening a new model for a changed file subscribes and refreshes content search
		const openDone = waitForFilter();
		const laterEntry = services.addModel(laterUri, 'const secondNeedle = "needle";');
		await openDone;

		assert.strictEqual(laterEntry.contentListenerCount(), 1);
		assert.strictEqual(model.hasResourceMatches(resources[1]), true);

		// Switching back to Path disposes model content listeners
		model.setMode(repository, SCMResourceSearchMode.Path);
		assert.strictEqual(services.getModelEntry(openUri)?.contentListenerCount(), 0);
		assert.strictEqual(laterEntry.contentListenerCount(), 0);
	});

	test('stops Enter and Space keydown propagation on clear and mode buttons without preventing default', () => {
		const { repository } = createRepository([URI.file('/repo/src/app.ts')]);
		const services = createServices();
		const model = store.add(new SCMResourceSearchModel(services.textFileService, services.modelService, services.labelService, services.scmService));
		const hoverService = new class extends mock<IHoverService>() {
			override setupDelayedHover(): IDisposable {
				return Disposable.None;
			}
		};

		const host = $('.scm-search');
		const win = getWindow(host);
		win.document.body.appendChild(host);
		store.add({ dispose: () => host.remove() });

		const widget = store.add(new SCMResourceSearchWidget(host, model, hoverService));
		widget.setRepository(repository);

		const clearBtn = host.querySelector<HTMLButtonElement>('button.scm-search-clear-button')!;
		const pathBtn = host.querySelector<HTMLButtonElement>('button.scm-search-mode-path')!;
		const contentBtn = host.querySelector<HTMLButtonElement>('button.scm-search-mode-content')!;

		let parentKeyDownCount = 0;
		const onParentKeyDown = () => { parentKeyDownCount++; };
		host.addEventListener('keydown', onParentKeyDown);
		store.add({ dispose: () => host.removeEventListener('keydown', onParentKeyDown) });

		for (const button of [clearBtn, pathBtn, contentBtn]) {
			for (const { key, code, keyCode } of [
				{ key: 'Enter', code: 'Enter', keyCode: 13 },
				{ key: ' ', code: 'Space', keyCode: 32 }
			]) {
				const event = new win.KeyboardEvent('keydown', { key, code, keyCode, bubbles: true, cancelable: true });
				button.dispatchEvent(event);
				assert.strictEqual(event.defaultPrevented, false, `Expected default not prevented for ${key} on ${button.className}`);
			}
		}

		assert.strictEqual(parentKeyDownCount, 0);
	});
});
