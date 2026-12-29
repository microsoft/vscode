/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Event } from '../../../../../base/common/event.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ConfigurationTarget, IConfigurationChangeEvent } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IRemoteAuthorityResolverService } from '../../../../../platform/remote/common/remoteAuthorityResolver.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import { ITunnelService, RemoteTunnel, TunnelProtocol } from '../../../../../platform/tunnel/common/tunnel.js';
import { IWorkspace, IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IWorkbenchEnvironmentService } from '../../../environment/common/environmentService.js';
import { IExtensionService } from '../../../extensions/common/extensions.js';
import { OnPortForward, PortsAttributes, TunnelModel } from '../../common/tunnelModel.js';

suite('PortsAttributes', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createAttributes(portsAttributes: Record<string, { label?: string; requireLocalPort?: boolean; protocol?: TunnelProtocol }>, otherPortsAttributes = {}) {
		const configurationService = new TestConfigurationService({
			'remote.portsAttributes': portsAttributes,
			'remote.otherPortsAttributes': otherPortsAttributes
		});
		store.add(configurationService.onDidChangeConfigurationEmitter);
		return store.add(new PortsAttributes(configurationService));
	}

	const selectors = [
		{ name: 'range', key: '3000-4000', host: 'localhost', commandLine: undefined },
		{ name: 'regex', key: 'server\\.js', host: 'localhost', commandLine: 'node server.js' },
		{ name: 'host-and-port', key: 'db:3000', host: 'db', commandLine: undefined }
	];

	for (const { name, key, host, commandLine } of selectors) {
		const fallback = {
			label: 'Fallback',
			onAutoForward: OnPortForward.Ignore,
			elevateIfNeeded: true,
			requireLocalPort: true,
			protocol: undefined
		};

		test(`applies requireLocalPort from ${name} rules`, () => {
			const actual = [true, false, undefined].map(requireLocalPort => {
				const attributes = createAttributes({ [key]: { label: 'Application', requireLocalPort } });
				const result = attributes.getAttributes(3000, host, commandLine);
				return { label: result?.label, requireLocalPort: result?.requireLocalPort };
			});

			assert.deepStrictEqual(actual, [
				{ label: 'Application', requireLocalPort: true },
				{ label: 'Application', requireLocalPort: false },
				{ label: 'Application', requireLocalPort: undefined }
			]);
		});

		test(`does not merge fallback attributes into requireLocalPort-only ${name} rules`, () => {
			const actual = [true, false].map(requireLocalPort => {
				const attributes = createAttributes({ [key]: { requireLocalPort } }, fallback);
				return attributes.getAttributes(3000, host, commandLine);
			});

			assert.deepStrictEqual(actual, [true, false].map(requireLocalPort => ({
				label: undefined,
				onAutoForward: undefined,
				elevateIfNeeded: undefined,
				requireLocalPort,
				protocol: undefined
			})));
		});

		test(`uses fallback attributes when a matching ${name} rule has no defined attributes`, () => {
			const actual = [{}, { requireLocalPort: undefined }].map(rule => {
				const attributes = createAttributes({ [key]: rule }, fallback);
				return attributes.getAttributes(3000, host, commandLine);
			});

			assert.deepStrictEqual(actual, [fallback, fallback]);
		});

		test(`does not apply an unmatched ${name} rule`, () => {
			const attributes = createAttributes({ [key]: { label: 'Application', requireLocalPort: false } }, fallback);
			assert.deepStrictEqual(attributes.getAttributes(5000, 'localhost', 'node client.js'), fallback);
		});
	}

	test('preserves exact-port requireLocalPort over matching range and regex rules', () => {
		const actual = [true, false].map(requireLocalPort => {
			const attributes = createAttributes({
				'3000': { requireLocalPort },
				'3000-4000': { requireLocalPort: !requireLocalPort },
				'server\\.js': { requireLocalPort: !requireLocalPort }
			});
			return attributes.getAttributes(3000, 'localhost', 'node server.js')?.requireLocalPort;
		});

		assert.deepStrictEqual(actual, [true, false]);
	});

	test('preserves range requireLocalPort when an exact-port rule leaves it unset', () => {
		const actual = [true, false].map(requireLocalPort => {
			const attributes = createAttributes({
				'3000-4000': { requireLocalPort },
				'3500': { label: 'Exact' }
			});
			const result = attributes.getAttributes(3500, 'localhost');
			return { label: result?.label, requireLocalPort: result?.requireLocalPort };
		});

		assert.deepStrictEqual(actual, [
			{ label: 'Exact', requireLocalPort: true },
			{ label: 'Exact', requireLocalPort: false }
		]);
	});

	test('preserves an explicit range value over a later matching regex rule', () => {
		const actual = [true, false].map(requireLocalPort => {
			const attributes = createAttributes({
				'3000-4000': { requireLocalPort },
				'server\\.js': { requireLocalPort: !requireLocalPort }
			});
			return attributes.getAttributes(3000, 'localhost', 'node server.js')?.requireLocalPort;
		});

		assert.deepStrictEqual(actual, [true, false]);
	});

	for (const range of ['3000-4000', '3500-4000']) {
		test(`preserves ${range} protocol when an exact-port rule leaves it unset`, () => {
			const actual = [TunnelProtocol.Http, TunnelProtocol.Https].map(protocol => {
				const attributes = createAttributes({
					[range]: { protocol },
					'3500': { label: 'Exact' }
				});
				const result = attributes.getAttributes(3500, 'localhost');
				return { label: result?.label, protocol: result?.protocol };
			});

			assert.deepStrictEqual(actual, [
				{ label: 'Exact', protocol: TunnelProtocol.Http },
				{ label: 'Exact', protocol: TunnelProtocol.Https }
			]);
		});

		test(`preserves explicit exact-port protocol over ${range}`, () => {
			const actual = [TunnelProtocol.Http, TunnelProtocol.Https].map(protocol => {
				const attributes = createAttributes({
					[range]: { protocol: protocol === TunnelProtocol.Http ? TunnelProtocol.Https : TunnelProtocol.Http },
					'3500': { protocol }
				});
				return attributes.getAttributes(3500, 'localhost')?.protocol;
			});

			assert.deepStrictEqual(actual, [TunnelProtocol.Http, TunnelProtocol.Https]);
		});
	}

	test('does not use fallback attributes when an empty exact-port rule follows a protocol-only range', () => {
		const actual = [{}, { protocol: undefined }].map(rule => {
			const attributes = createAttributes({
				'3000-4000': { protocol: TunnelProtocol.Https },
				'3500': rule
			}, { label: 'Fallback', protocol: TunnelProtocol.Http });
			return attributes.getAttributes(3500, 'localhost');
		});
		const expected = {
			label: undefined,
			onAutoForward: undefined,
			elevateIfNeeded: undefined,
			requireLocalPort: undefined,
			protocol: TunnelProtocol.Https
		};

		assert.deepStrictEqual(actual, [expected, expected]);
	});
});

suite('TunnelModel', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createModel(portsAttributes: Record<string, { label?: string; protocol?: TunnelProtocol }>) {
		const configurationService = new TestConfigurationService({ 'remote.portsAttributes': portsAttributes });
		store.add(configurationService.onDidChangeConfigurationEmitter);
		const environmentTunnels: { port: number; protocol: string }[] = [];
		const model = store.add(new TunnelModel(
			new class extends mock<ITunnelService>() {
				override readonly tunnels = Promise.resolve<readonly RemoteTunnel[]>([]);
				override readonly onTunnelOpened = Event.None;
				override readonly onTunnelClosed = Event.None;
				override setEnvironmentTunnel(_host: string, port: number, _localAddress: string, _privacy: string, protocol: string) {
					environmentTunnels.push({ port, protocol });
				}
			},
			store.add(new InMemoryStorageService()),
			configurationService,
			new class extends mock<IWorkbenchEnvironmentService>() {
				override readonly remoteAuthority = 'test';
			},
			new class extends mock<IRemoteAuthorityResolverService>() { },
			new class extends mock<IWorkspaceContextService>() {
				override getWorkspace() { return new class extends mock<IWorkspace>() { }; }
			},
			new NullLogService(),
			new class extends mock<IDialogService>() { },
			new class extends mock<IExtensionService>() { },
			store.add(new MockContextKeyService()),
		));
		const changeSetting = async (value: typeof portsAttributes) => {
			await configurationService.setUserConfiguration('remote.portsAttributes', value);
			configurationService.onDidChangeConfigurationEmitter.fire(new class extends mock<IConfigurationChangeEvent>() {
				override readonly source = ConfigurationTarget.USER;
				override affectsConfiguration(key: string) { return key === 'remote.portsAttributes'; }
			});
			// Let the asynchronous attribute update finish
			await new Promise(resolve => setTimeout(resolve, 0));
		};
		return { model, environmentTunnels, changeSetting };
	}

	function describeDetected(model: TunnelModel) {
		return Array.from(model.detected.values()).map(tunnel => ({ port: tunnel.remotePort, name: tunnel.name, protocol: tunnel.protocol, localUri: tunnel.localUri.toString() }));
	}

	test('does not ask a removed attributes provider', async () => {
		const { model } = createModel({});
		const asked: string[] = [];
		const addProvider = (name: string) => model.addAttributesProvider({
			async providePortAttributes() {
				asked.push(name);
				return [];
			}
		});
		const first = addProvider('first');
		store.add(addProvider('second'));

		first.dispose();
		await model.getAttributes([{ host: 'localhost', port: 3000 }]);

		assert.deepStrictEqual(asked, ['second']);
	});

	test('applies the configured label and protocol to environment tunnels, also after the setting changes', async () => {
		const { model, environmentTunnels, changeSetting } = createModel({ '3000': { label: 'Web', protocol: TunnelProtocol.Https } });
		model.addEnvironmentTunnels([
			{ remoteAddress: { host: 'localhost', port: 3000 }, localAddress: 'localhost:3000' },
			{ remoteAddress: { host: 'localhost', port: 4000 }, localAddress: 'localhost:4000', protocol: 'https' },
		]);
		const initial = describeDetected(model);

		await changeSetting({ '3000': { label: 'Renamed', protocol: TunnelProtocol.Http }, '4000': { label: 'Api', protocol: TunnelProtocol.Http } });

		assert.deepStrictEqual({ initial, updated: describeDetected(model), environmentTunnels }, {
			initial: [
				{ port: 3000, name: 'Web', protocol: TunnelProtocol.Https, localUri: 'https://localhost:3000/' },
				{ port: 4000, name: undefined, protocol: TunnelProtocol.Https, localUri: 'https://localhost:4000/' },
			],
			updated: [
				{ port: 3000, name: 'Renamed', protocol: TunnelProtocol.Http, localUri: 'http://localhost:3000/' },
				// The protocol of the tunnel descriptor wins over the setting
				{ port: 4000, name: 'Api', protocol: TunnelProtocol.Https, localUri: 'https://localhost:4000/' },
			],
			environmentTunnels: [
				{ port: 3000, protocol: TunnelProtocol.Https },
				{ port: 4000, protocol: TunnelProtocol.Https },
				{ port: 3000, protocol: TunnelProtocol.Http },
			],
		});
	});

	test('clears a removed configured label from environment tunnels, but keeps a label the user set', async () => {
		const { model, changeSetting } = createModel({ '3000': { label: 'Web' }, '4000': { label: 'Api' }, '5000': { label: '' } });
		model.addEnvironmentTunnels([
			{ remoteAddress: { host: 'localhost', port: 3000 }, localAddress: 'localhost:3000' },
			{ remoteAddress: { host: 'localhost', port: 4000 }, localAddress: 'localhost:4000' },
			{ remoteAddress: { host: 'localhost', port: 5000 }, localAddress: 'localhost:5000' },
		]);
		await model.name('localhost', 4000, 'Custom');
		await model.name('localhost', 5000, 'Other');

		await changeSetting({ '3000': { label: '' }, '5000': { protocol: TunnelProtocol.Http } });

		assert.deepStrictEqual(describeDetected(model).map(({ port, name }) => ({ port, name })), [
			{ port: 3000, name: undefined },
			{ port: 4000, name: 'Custom' },
			{ port: 5000, name: 'Other' },
		]);
	});

	test('keeps a label the user set when the configured label is unchanged', async () => {
		const { model, changeSetting } = createModel({ '3000': { label: 'Web' } });
		model.addEnvironmentTunnels([
			{ remoteAddress: { host: 'localhost', port: 3000 }, localAddress: 'localhost:3000' },
		]);
		await model.name('localhost', 3000, 'Custom');

		await changeSetting({ '3000': { label: 'Web', protocol: TunnelProtocol.Https }, '4000': { label: 'Api' } });

		assert.deepStrictEqual(describeDetected(model).map(({ port, name, protocol }) => ({ port, name, protocol })), [
			{ port: 3000, name: 'Custom', protocol: TunnelProtocol.Https },
		]);
	});

	test('applies command line rules to environment tunnels that were added before the candidates', async () => {
		const { model, changeSetting } = createModel({});
		model.addEnvironmentTunnels([
			{ remoteAddress: { host: 'localhost', port: 3000 }, localAddress: 'localhost:3000' },
		]);
		await model.setCandidates([{ host: 'localhost', port: 3000, detail: 'node server.js', pid: 42 }]);

		await changeSetting({ 'server\\.js': { label: 'Server', protocol: TunnelProtocol.Https } });

		assert.deepStrictEqual(Array.from(model.detected.values()).map(tunnel => ({ name: tunnel.name, protocol: tunnel.protocol, runningProcess: tunnel.runningProcess, pid: tunnel.pid })), [
			{ name: 'Server', protocol: TunnelProtocol.Https, runningProcess: 'node server.js', pid: 42 },
		]);
	});
});
