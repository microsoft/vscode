/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IMenuService, MenuId } from '../../../../../platform/actions/common/actions.js';
import { MenuService } from '../../../../../platform/actions/common/menuService.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import { ITunnelService, RemoteTunnel, TunnelPrivacyId, TunnelProtocol } from '../../../../../platform/tunnel/common/tunnel.js';
import { IViewDescriptorService, ViewContainerLocation } from '../../../../common/views.js';
import { IExternalUriOpener, IExternalUriOpenerService } from '../../../externalUriOpener/common/externalUriOpenerService.js';
import { IHostService } from '../../../../services/host/browser/host.js';
import { NotificationService } from '../../../../services/notification/common/notificationService.js';
import { IRemoteExplorerService } from '../../../../services/remote/common/remoteExplorerService.js';
import { Tunnel, TunnelModel } from '../../../../services/remote/common/tunnelModel.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { isCandidateRemappedTunnelLocalEndpoint, OnAutoForwardedAction } from '../../browser/remoteExplorer.js';
import { OpenPortInPreviewAction, TunnelPanel } from '../../browser/tunnelView.js';

suite('TunnelPanel', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('Port Visibility lists each option once after a provider update and removes it on disposal', () => {
		const context = store.add(new ContextKeyService(new TestConfigurationService()));
		const services = workbenchInstantiationService({ contextKeyService: () => context }, store);
		const menus = services.stub(IMenuService, store.add(services.createInstance(MenuService)));
		services.stub(IViewDescriptorService, { getViewLocationById: () => ViewContainerLocation.Panel, onDidChangeLocation: Event.None });
		services.stub(IRemoteExplorerService, {});
		const providerAdded = store.add(new Emitter<void>());
		const privacyOptions = [
			{ id: TunnelPrivacyId.Private, label: 'Private', themeIcon: 'lock' },
			{ id: TunnelPrivacyId.Public, label: 'Public', themeIcon: 'globe' },
		];
		services.stub(ITunnelService, { privacyOptions, canChangePrivacy: true, canChangeProtocol: true, onAddedTunnelProvider: providerAdded.event });
		const panel = store.add(services.createInstance(TunnelPanel, upcastPartial({}), { id: TunnelPanel.ID, title: 'Ports' }));
		const menu = () => menus.getMenuActions(MenuId.TunnelPrivacy, context.createOverlay([['tunnelPrivacy', TunnelPrivacyId.Public]])).flatMap(([, actions]) => actions);

		privacyOptions.push(...privacyOptions);
		providerAdded.fire();
		const actions = menu();
		panel.dispose();

		assert.deepStrictEqual({
			options: actions.map(({ label, checked }) => ({ label, checked })),
			remainingItems: menu().map(action => action.id),
			remainingCommands: actions.filter(action => CommandsRegistry.getCommand(action.id)).map(action => action.id),
		}, {
			options: [{ label: 'Private', checked: false }, { label: 'Public', checked: true }],
			remainingItems: [],
			remainingCommands: [],
		});
	});
});

suite('AutomaticPortForwarding', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('preserves navigation links after elevating a port without interpreting its label', async () => {
		const label = '[Open](command:unexpected)';
		const tunnel: RemoteTunnel = {
			tunnelRemoteHost: 'localhost',
			tunnelRemotePort: 80,
			tunnelLocalPort: 8080,
			localAddress: 'localhost:8080',
			privacy: TunnelPrivacyId.Private,
			dispose: async () => { },
		};
		const elevatedTunnel: RemoteTunnel = { ...tunnel, tunnelLocalPort: 80, localAddress: 'localhost:80' };
		const prompts: Parameters<INotificationService['prompt']>[] = [];
		const notificationService = store.add(new class extends NotificationService {
			override prompt(...args: Parameters<INotificationService['prompt']>) {
				prompts.push(args);
				return super.prompt(...args);
			}
		}(store.add(new InMemoryStorageService())));
		store.add(toDisposable(() => {
			for (const notification of [...notificationService.model.notifications]) {
				notification.close();
			}
		}));
		const forwarded: Parameters<IRemoteExplorerService['forward']>[0][] = [];
		const action = store.add(new OnAutoForwardedAction(
			notificationService,
			new class extends mock<IRemoteExplorerService>() {
				override readonly tunnelModel = new class extends mock<TunnelModel>() {
					override async getAttributes() {
						return new Map([[80, { label, onAutoForward: undefined, elevateIfNeeded: undefined, requireLocalPort: undefined, protocol: undefined }]]);
					}
				};
				override async close(): Promise<void> { }
				override async forward(properties: Parameters<IRemoteExplorerService['forward']>[0]) {
					forwarded.push(properties);
					return elevatedTunnel;
				}
			},
			new class extends mock<IOpenerService>() { },
			new class extends mock<IExternalUriOpenerService>() { },
			new class extends mock<ITunnelService>() {
				override readonly canElevate = true;
				override isPortPrivileged(port: number): boolean { return port < 1024; }
			},
			new class extends mock<IHostService>() {
				override async hadLastFocus(): Promise<boolean> { return true; }
			},
			new NullLogService(),
			store.add(new MockContextKeyService()),
		));

		await action.doAction([tunnel]);
		const initial = notificationService.model.notifications[0].message;
		const elevateChoice = prompts[0][2].find(choice => choice.label === 'Use Port 80 as Sudo...');
		assert.ok(elevateChoice);
		await elevateChoice.run();
		const elevated = notificationService.model.notifications[0].message;

		assert.deepStrictEqual({
			notificationCount: notificationService.model.notifications.length,
			initialLinks: initial.linkedText.nodes.filter(node => typeof node !== 'string'),
			elevatedText: elevated.linkedText.toString(),
			elevatedLinks: elevated.linkedText.nodes.filter(node => typeof node !== 'string'),
			forwarded: forwarded.map(properties => ({ remote: properties.remote, local: properties.local, elevateIfNeeded: properties.elevateIfNeeded })),
		}, {
			notificationCount: 1,
			initialLinks: [{ label: 'See all forwarded ports', href: `command:${TunnelPanel.ID}.focus` }],
			elevatedText: `Your application (${label}) running on port 80 is available.  See all forwarded ports`,
			elevatedLinks: [{ label: 'See all forwarded ports', href: `command:${TunnelPanel.ID}.focus` }],
			forwarded: [{ remote: { host: 'localhost', port: 80 }, local: 80, elevateIfNeeded: true }],
		});
	});

	test('previews a forwarded port with the protocol of its tunnel', async () => {
		const previews: { href: string; sourceUri: string }[] = [];
		const preview = async (protocol: TunnelProtocol) => {
			const model = new class extends mock<TunnelModel>() {
				override readonly forwarded = new Map([['localhost:3000', upcastPartial<Tunnel>({ remoteHost: 'localhost', remotePort: 3000, protocol, localUri: URI.parse(`${protocol}://localhost:3001`) })]]);
				override readonly detected = new Map<string, Tunnel>();
			};
			const externalOpenerService = new class extends mock<IExternalUriOpenerService>() {
				override async getOpener() {
					return upcastPartial<IExternalUriOpener>({
						openExternalUri: async (href, ctx) => {
							previews.push({ href, sourceUri: ctx.sourceUri.toString() });
							return true;
						}
					});
				}
			};
			await OpenPortInPreviewAction.run(model, new class extends mock<IOpenerService>() { }, externalOpenerService, 'localhost:3000');
		};

		await preview(TunnelProtocol.Http);
		await preview(TunnelProtocol.Https);

		assert.deepStrictEqual(previews, [
			{ href: 'http://localhost:3001/', sourceUri: 'http://localhost:3000/' },
			{ href: 'https://localhost:3001/', sourceUri: 'https://localhost:3000/' },
		]);
	});

	test('identifies remapped local tunnel ports', () => {
		const tunnels = [
			{ remotePort: 3000, localPort: 3001 },
			{ remotePort: 4000, localPort: 4000 },
			{ remotePort: 5000, localPort: undefined },
		];
		const candidates = [
			{ host: 'localhost', port: 3001 },
			{ host: '127.0.0.1', port: 3001 },
			{ host: '0.0.0.0', port: 3001 },
			{ host: 'example.com', port: 3001 },
			{ host: 'localhost', port: 3000 },
			{ host: 'localhost', port: 4000 },
			{ host: 'localhost', port: 5000 },
			{ host: 'localhost', port: 6000 },
		];

		assert.deepStrictEqual(candidates.map(candidate => isCandidateRemappedTunnelLocalEndpoint(candidate, tunnels)), [
			true,
			true,
			true,
			false,
			false,
			false,
			false,
			false,
		]);
	});
});
