/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { CancellationError } from '../../../../../base/common/errors.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ExternalUriOpenerPriority } from '../../../../../editor/common/languages.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ViewColumn } from '../../../../../platform/editor/common/editor.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { IOpenerService, OpenOptions } from '../../../../../platform/opener/common/opener.js';
import { IPickOptions, IQuickInputService, IQuickPickItem, QuickPickInput } from '../../../../../platform/quickinput/common/quickInput.js';
import { ExternalUriOpenerService, IExternalOpenerProvider, IExternalUriOpener, ILinkHandler } from '../../common/externalUriOpenerService.js';


class MockQuickInputService implements Partial<IQuickInputService> {

	constructor(
		private readonly pickIndex: number
	) { }

	public pick<T extends IQuickPickItem>(picks: Promise<QuickPickInput<T>[]> | QuickPickInput<T>[], options?: IPickOptions<T> & { canPickMany: true }, token?: CancellationToken): Promise<T[]>;
	public pick<T extends IQuickPickItem>(picks: Promise<QuickPickInput<T>[]> | QuickPickInput<T>[], options?: IPickOptions<T> & { canPickMany: false }, token?: CancellationToken): Promise<T>;
	public async pick<T extends IQuickPickItem>(picks: Promise<QuickPickInput<T>[]> | QuickPickInput<T>[], options?: Omit<IPickOptions<T>, 'canPickMany'>, token?: CancellationToken): Promise<T | undefined> {
		const resolvedPicks = await picks;
		const item = resolvedPicks[this.pickIndex];
		if (item.type === 'separator') {
			return undefined;
		}
		return item;
	}

}

suite('ExternalUriOpenerService', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	let instantiationService: TestInstantiationService;

	setup(() => {
		instantiationService = disposables.add(new TestInstantiationService());

		instantiationService.stub(IConfigurationService, new TestConfigurationService());
		instantiationService.stub(IOpenerService, {
			registerExternalOpener: () => { return Disposable.None; }
		});
	});

	test('Should not open if there are no openers', async () => {
		const externalUriOpenerService = disposables.add(instantiationService.createInstance(ExternalUriOpenerService));

		externalUriOpenerService.registerExternalOpenerProvider(new class implements IExternalOpenerProvider {
			async *getOpeners(_targetUri: URI): AsyncGenerator<IExternalUriOpener> {
				// noop
			}
		});

		const uri = URI.parse('http://contoso.com');
		const didOpen = await externalUriOpenerService.openExternal(uri.toString(), { sourceUri: uri, sourceHref: uri.toString() }, CancellationToken.None);
		assert.strictEqual(didOpen, false);
	});

	test('Should prompt if there is at least one enabled opener', async () => {
		instantiationService.stub(IQuickInputService, new MockQuickInputService(0));

		const externalUriOpenerService = disposables.add(instantiationService.createInstance(ExternalUriOpenerService));

		let openedWithEnabled = false;
		let viewColumn: ViewColumn | undefined;
		externalUriOpenerService.registerExternalOpenerProvider(new class implements IExternalOpenerProvider {
			async *getOpeners(_targetUri: URI): AsyncGenerator<IExternalUriOpener> {
				yield {
					id: 'disabled-id',
					label: 'disabled',
					canOpen: async () => ExternalUriOpenerPriority.None,
					openExternalUri: async () => true,
				};
				yield {
					id: 'enabled-id',
					label: 'enabled',
					canOpen: async () => ExternalUriOpenerPriority.Default,
					openExternalUri: async (_uri, context) => {
						openedWithEnabled = true;
						viewColumn = context.viewColumn;
						return true;
					}
				};
			}
		});

		const uri = URI.parse('http://contoso.com');
		const didOpen = await externalUriOpenerService.openExternal(uri.toString(), { sourceUri: uri, sourceHref: uri.toString(), viewColumn: ViewColumn.Beside }, CancellationToken.None);
		assert.deepStrictEqual({ didOpen, openedWithEnabled, viewColumn }, { didOpen: true, openedWithEnabled: true, viewColumn: ViewColumn.Beside });
	});

	test('Should automatically pick single preferred opener without prompt', async () => {
		const externalUriOpenerService = disposables.add(instantiationService.createInstance(ExternalUriOpenerService));

		let openedWithPreferred = false;
		externalUriOpenerService.registerExternalOpenerProvider(new class implements IExternalOpenerProvider {
			async *getOpeners(_targetUri: URI): AsyncGenerator<IExternalUriOpener> {
				yield {
					id: 'other-id',
					label: 'other',
					canOpen: async () => ExternalUriOpenerPriority.Default,
					openExternalUri: async () => {
						return true;
					}
				};
				yield {
					id: 'preferred-id',
					label: 'preferred',
					canOpen: async () => ExternalUriOpenerPriority.Preferred,
					openExternalUri: async () => {
						openedWithPreferred = true;
						return true;
					}
				};
			}
		});

		const uri = URI.parse('http://contoso.com');
		const didOpen = await externalUriOpenerService.openExternal(uri.toString(), { sourceUri: uri, sourceHref: uri.toString() }, CancellationToken.None);
		assert.strictEqual(didOpen, true);
		assert.strictEqual(openedWithPreferred, true);
	});

	test('Should prefer requested and configured openers, and pass the link as written', async () => {
		const configurationService = new TestConfigurationService();
		instantiationService.stub(IConfigurationService, configurationService);
		instantiationService.stub(IQuickInputService, new MockQuickInputService(0));
		const href = 'http://contoso.com/search?q=a%26b';
		const sourceHref = 'http://localhost:3000/search?q=a%26b';

		const open = async (priorities: Record<string, ExternalUriOpenerPriority>, preferredOpenerId?: string) => {
			const opened: string[] = [];
			const sourceHrefs: string[] = [];
			const externalUriOpenerService = disposables.add(instantiationService.createInstance(ExternalUriOpenerService));
			disposables.add(externalUriOpenerService.registerExternalOpenerProvider(new class implements IExternalOpenerProvider {
				async *getOpeners(_targetUri: URI): AsyncGenerator<IExternalUriOpener> {
					for (const [id, priority] of Object.entries(priorities)) {
						yield {
							id, label: id, canOpen: async () => priority,
							openExternalUri: async (openedHref, context) => {
								opened.push(`${id}:${openedHref}`);
								sourceHrefs.push(context.sourceHref);
								return true;
							}
						};
					}
				}
			}));
			const didOpen = await externalUriOpenerService.openExternal(href, { sourceUri: URI.parse(sourceHref), sourceHref, preferredOpenerId }, CancellationToken.None);
			assert.deepStrictEqual(sourceHrefs, opened.map(() => sourceHref));
			return { didOpen, opened };
		};

		const results = {
			onlyOptional: await open({ a: ExternalUriOpenerPriority.Option, b: ExternalUriOpenerPriority.Option }),
			singleDefault: await open({ a: ExternalUriOpenerPriority.None, b: ExternalUriOpenerPriority.Default }),
			defaultWinsOverOptional: await open({ a: ExternalUriOpenerPriority.Option, b: ExternalUriOpenerPriority.Default }),
			severalDefaultsPrompt: await open({ a: ExternalUriOpenerPriority.Default, b: ExternalUriOpenerPriority.Default }),
			firstOfSeveralPreferred: await open({ a: ExternalUriOpenerPriority.Preferred, b: ExternalUriOpenerPriority.Preferred }),
			requestedDisabled: await open({ a: ExternalUriOpenerPriority.Preferred, b: ExternalUriOpenerPriority.None }, 'b'),
			requestedDefault: await open({ a: ExternalUriOpenerPriority.Preferred }, 'default'),
			requestedUnknown: await open({ a: ExternalUriOpenerPriority.Preferred }, 'unknown'),
		};
		await configurationService.setUserConfiguration('workbench.externalUriOpeners', { 'contoso.com': 'b' });
		const configured = await open({ a: ExternalUriOpenerPriority.Preferred, b: ExternalUriOpenerPriority.None });

		assert.deepStrictEqual({ ...results, configured }, {
			onlyOptional: { didOpen: false, opened: [] },
			singleDefault: { didOpen: true, opened: [`b:${href}`] },
			defaultWinsOverOptional: { didOpen: true, opened: [`b:${href}`] },
			severalDefaultsPrompt: { didOpen: true, opened: [`a:${href}`] },
			firstOfSeveralPreferred: { didOpen: true, opened: [`a:${href}`] },
			requestedDisabled: { didOpen: true, opened: [`b:${href}`] },
			requestedDefault: { didOpen: false, opened: [] },
			requestedUnknown: { didOpen: true, opened: [`a:${href}`] },
			configured: { didOpen: true, opened: [`b:${href}`] },
		});
	});

	test('Should get the requested or best opener, including optional ones', async () => {
		const externalUriOpenerService = disposables.add(instantiationService.createInstance(ExternalUriOpenerService));
		disposables.add(externalUriOpenerService.registerExternalOpenerProvider(new class implements IExternalOpenerProvider {
			async *getOpeners(_targetUri: URI): AsyncGenerator<IExternalUriOpener> {
				yield { id: 'optional', label: 'optional', canOpen: async () => ExternalUriOpenerPriority.Option, openExternalUri: async () => true };
				yield { id: 'enabled', label: 'enabled', canOpen: async () => ExternalUriOpenerPriority.Default, openExternalUri: async () => true };
			}
		}));

		const uri = URI.parse('http://contoso.com');
		const opener = await externalUriOpenerService.getOpener(uri, { sourceUri: uri }, CancellationToken.None);
		assert.strictEqual(opener?.id, 'enabled');
	});

	test('Should log failing openers but not cancelled ones', async () => {
		const errors: unknown[] = [];
		instantiationService.stub(ILogService, new class extends NullLogService { override error(error: unknown) { errors.push(error); } });
		const failure = new Error('failed');
		const externalUriOpenerService = disposables.add(instantiationService.createInstance(ExternalUriOpenerService));
		disposables.add(externalUriOpenerService.registerExternalOpenerProvider(new class implements IExternalOpenerProvider {
			async *getOpeners(_targetUri: URI): AsyncGenerator<IExternalUriOpener> {
				yield { id: 'cancelled', label: 'cancelled', canOpen: async () => { throw new CancellationError(); }, openExternalUri: async () => true };
				yield { id: 'failing', label: 'failing', canOpen: async () => { throw failure; }, openExternalUri: async () => true };
			}
		}));

		const uri = URI.parse('http://contoso.com');
		const opener = await externalUriOpenerService.getOpener(uri, { sourceUri: uri }, CancellationToken.None);
		assert.deepStrictEqual({ opener, errors }, { opener: undefined, errors: [failure] });
	});

	test('Should list link handlers with the one opening the link by default first', async () => {
		const configurationService = new TestConfigurationService();
		instantiationService.stub(IConfigurationService, configurationService);
		const opened: unknown[] = [];
		instantiationService.stub(IOpenerService, {
			registerExternalOpener: () => Disposable.None,
			open: async (target: URI | string, options?: OpenOptions) => {
				opened.push({ target, options });
				return true;
			}
		});
		const href = 'http://contoso.com/search?q=a%26b';

		const getLinkHandlers = async (priorities: Record<string, ExternalUriOpenerPriority>) => {
			const externalUriOpenerService = disposables.add(instantiationService.createInstance(ExternalUriOpenerService));
			disposables.add(externalUriOpenerService.registerExternalOpenerProvider(new class implements IExternalOpenerProvider {
				async *getOpeners(_targetUri: URI): AsyncGenerator<IExternalUriOpener> {
					for (const [id, priority] of Object.entries(priorities)) {
						yield { id, label: `Label ${id}`, canOpen: async () => priority, openExternalUri: async () => true };
					}
				}
			}));
			return externalUriOpenerService.getLinkHandlers(href, CancellationToken.None);
		};
		const summarize = (handlers: readonly ILinkHandler[]) => handlers.map(({ id, label, isDefault }) => `${id}${id === 'default' ? '' : `:${label}`}${isDefault ? ' (default)' : ''}`);

		const preferred = await getLinkHandlers({ option: ExternalUriOpenerPriority.Option, disabled: ExternalUriOpenerPriority.None, preferred: ExternalUriOpenerPriority.Preferred });
		await preferred[2].open({ openToSide: true });
		const results = {
			preferred: summarize(preferred),
			onlyOptional: summarize(await getLinkHandlers({ option: ExternalUriOpenerPriority.Option })),
			prompt: summarize(await getLinkHandlers({ a: ExternalUriOpenerPriority.Default, b: ExternalUriOpenerPriority.Default })),
			noOpeners: summarize(await getLinkHandlers({})),
		};
		await configurationService.setUserConfiguration('workbench.externalUriOpeners', { 'contoso.com': 'disabled' });
		const configured = summarize(await getLinkHandlers({ preferred: ExternalUriOpenerPriority.Preferred, disabled: ExternalUriOpenerPriority.None }));

		assert.deepStrictEqual({ ...results, configured, opened }, {
			preferred: ['preferred:Label preferred (default)', 'option:Label option', 'default'],
			onlyOptional: ['default (default)', 'option:Label option'],
			prompt: ['a:Label a', 'b:Label b', 'default'],
			noOpeners: [],
			configured: ['disabled:Label disabled (default)', 'preferred:Label preferred', 'default'],
			opened: [{ target: href, options: { openToSide: true, allowContributedOpeners: 'default' } }],
		});
	});

	test('Should open targetUri through openerService when canOpen returns a targetUri', async () => {
		const opened: { target: string; options: OpenOptions | undefined }[] = [];
		instantiationService.stub(IOpenerService, {
			registerExternalOpener: () => Disposable.None,
			open: async (target: URI | string, options?: OpenOptions) => {
				opened.push({ target: target.toString(), options });
				return true;
			}
		});
		const externalUriOpenerService = disposables.add(instantiationService.createInstance(ExternalUriOpenerService));
		let openExternalUriCalled = false;
		const mappedUri = URI.parse('github-pr://microsoft/vscode/123');
		disposables.add(externalUriOpenerService.registerExternalOpenerProvider(new class implements IExternalOpenerProvider {
			async *getOpeners(_targetUri: URI): AsyncGenerator<IExternalUriOpener> {
				yield {
					id: 'pr-target-uri',
					label: 'Open PR',
					canOpen: async () => ({ priority: ExternalUriOpenerPriority.Preferred, targetUri: mappedUri }),
					openExternalUri: async () => {
						openExternalUriCalled = true;
						return true;
					},
				};
			}
		}));

		const sourceUri = URI.parse('https://github.com/microsoft/vscode/pull/123');
		const didOpen = await externalUriOpenerService.openExternal(sourceUri.toString(), {
			sourceUri,
			sourceHref: sourceUri.toString(),
			viewColumn: ViewColumn.Beside,
		}, CancellationToken.None);

		assert.deepStrictEqual({ didOpen, openExternalUriCalled, opened }, {
			didOpen: true,
			openExternalUriCalled: false,
			opened: [{
				target: mappedUri.toString(),
				options: { fromUserGesture: true, allowContributedOpeners: false, openToSide: true },
			}],
		});
	});

	test('Should reject http/https/command targetUri schemes returned by canOpen', async () => {
		const warnings: string[] = [];
		instantiationService.stub(ILogService, new class extends NullLogService { override warn(message: string) { warnings.push(message); } });
		const opened: string[] = [];
		instantiationService.stub(IOpenerService, {
			registerExternalOpener: () => Disposable.None,
			open: async (target: URI | string) => {
				opened.push(target.toString());
				return true;
			}
		});
		const externalUriOpenerService = disposables.add(instantiationService.createInstance(ExternalUriOpenerService));
		disposables.add(externalUriOpenerService.registerExternalOpenerProvider(new class implements IExternalOpenerProvider {
			async *getOpeners(_targetUri: URI): AsyncGenerator<IExternalUriOpener> {
				yield {
					id: 'bad-target-uri',
					label: 'Bad Opener',
					canOpen: async () => ({ priority: ExternalUriOpenerPriority.Preferred, targetUri: URI.parse('command:evil') }),
					openExternalUri: async () => true,
				};
			}
		}));

		const sourceUri = URI.parse('https://example.com');
		const didOpen = await externalUriOpenerService.openExternal(sourceUri.toString(), { sourceUri, sourceHref: sourceUri.toString() }, CancellationToken.None);

		// Also verify case-insensitive scheme rejection (e.g. HTTPS://)
		const upperOpenerService = disposables.add(instantiationService.createInstance(ExternalUriOpenerService));
		disposables.add(upperOpenerService.registerExternalOpenerProvider(new class implements IExternalOpenerProvider {
			async *getOpeners(_targetUri: URI): AsyncGenerator<IExternalUriOpener> {
				yield {
					id: 'upper-http-target-uri',
					label: 'Upper HTTPS Opener',
					canOpen: async () => ({ priority: ExternalUriOpenerPriority.Preferred, targetUri: URI.parse('HTTPS://example.com') }),
					openExternalUri: async () => true,
				};
			}
		}));
		const didOpenUpper = await upperOpenerService.openExternal(sourceUri.toString(), { sourceUri, sourceHref: sourceUri.toString() }, CancellationToken.None);
		assert.deepStrictEqual({ didOpen, didOpenUpper, opened, warningCount: warnings.length }, { didOpen: false, didOpenUpper: false, opened: [], warningCount: 2 });
	});

	test('Should route getOpener() results through targetUri', async () => {
		const opened: string[] = [];
		instantiationService.stub(IOpenerService, {
			registerExternalOpener: () => Disposable.None,
			open: async (target: URI | string) => {
				opened.push(target.toString());
				return true;
			}
		});
		const externalUriOpenerService = disposables.add(instantiationService.createInstance(ExternalUriOpenerService));
		const mappedUri = URI.parse('demo-pr://microsoft/vscode/99');
		disposables.add(externalUriOpenerService.registerExternalOpenerProvider(new class implements IExternalOpenerProvider {
			async *getOpeners(_targetUri: URI): AsyncGenerator<IExternalUriOpener> {
				yield {
					id: 'pr-target-uri',
					label: 'Open PR',
					canOpen: async () => ({ priority: ExternalUriOpenerPriority.Preferred, targetUri: mappedUri }),
					openExternalUri: async () => { throw new Error('should not be called'); },
				};
			}
		}));

		const sourceUri = URI.parse('https://github.com/microsoft/vscode/pull/99');
		const opener = await externalUriOpenerService.getOpener(sourceUri, { sourceUri }, CancellationToken.None);
		assert.ok(opener);
		const didOpen = await opener.openExternalUri(sourceUri.toString(), { sourceUri, sourceHref: sourceUri.toString() }, CancellationToken.None);
		assert.deepStrictEqual({ didOpen, opened }, { didOpen: true, opened: [mappedUri.toString()] });
	});
});
