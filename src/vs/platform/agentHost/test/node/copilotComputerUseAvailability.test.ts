/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { COMPUTER_USE_TURN_ON_REQUEST_KEY } from '../../common/computerUse.js';
import type { ICopilotRuntimePlugin } from '../../node/copilot/copilotComputerUseActivationTool.js';
import { CopilotComputerUseAvailability, getComputerUseAvailability, type ICopilotComputerUseManagedSettings, type ICopilotComputerUseRuntime } from '../../node/copilot/copilotComputerUseAvailability.js';
import { TestComputerUseConfiguration } from './copilotComputerUseTestUtils.js';

function computerUsePlugin(enabled: boolean): ICopilotRuntimePlugin {
	return { name: 'computer-use', source: 'builtin', enabled };
}

const turnedOff: ICopilotComputerUseManagedSettings = { failClosed: false, settings: { features: { computerUse: false } } };
const noPolicy: ICopilotComputerUseManagedSettings = { failClosed: false };

/** The shared runtime as the Copilot agent exposes it, recording what it was asked to do. */
class TestComputerUseRuntime implements ICopilotComputerUseRuntime {
	offered = true;
	local = true;
	plugins: readonly ICopilotRuntimePlugin[] | Error | undefined = [computerUsePlugin(false)];
	managedSettings: ICopilotComputerUseManagedSettings | undefined | Error = noPolicy;
	readonly calls: string[] = [];

	isOffered(): boolean {
		return this.offered;
	}

	canOffer(): boolean {
		return this.local;
	}

	async listPlugins(): Promise<readonly ICopilotRuntimePlugin[] | undefined> {
		if (this.plugins instanceof Error) {
			throw this.plugins;
		}
		return this.plugins;
	}

	async resolveManagedSettings(): Promise<ICopilotComputerUseManagedSettings | undefined> {
		if (this.managedSettings instanceof Error) {
			throw this.managedSettings;
		}
		return this.managedSettings;
	}

	async enablePlugin(): Promise<void> {
		this.calls.push('enable');
		this.plugins = [computerUsePlugin(true)];
	}

	async reloadLiveChats(): Promise<void> {
		this.calls.push('reload');
	}
}

suite('CopilotComputerUseAvailability', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function create(runtime = new TestComputerUseRuntime(), configuration = store.add(new TestComputerUseConfiguration())) {
		const availability = store.add(new CopilotComputerUseAvailability(runtime, configuration, new NullLogService()));
		return { runtime, configuration, availability };
	}

	test('maps the runtime\'s plugins and the organization\'s policy to the availability, offering nothing when either is unknown', () => {
		assert.deepStrictEqual({
			off: getComputerUseAvailability([computerUsePlugin(false)], false),
			on: getComputerUseAvailability([computerUsePlugin(true)], false),
			blocked: getComputerUseAvailability([computerUsePlugin(true)], true),
			notInstalled: getComputerUseAvailability([{ name: 'computer-use', enabled: false }, { name: 'browser-use', source: 'builtin', enabled: false }], false),
			pluginsUnknown: getComputerUseAvailability(undefined, false),
			policyUnknown: getComputerUseAvailability([computerUsePlugin(false)], undefined),
		}, {
			off: 'off',
			on: 'on',
			blocked: 'blocked',
			notInstalled: 'notInstalled',
			pluginsUnknown: undefined,
			policyUnknown: undefined,
		});
	});

	test('publishes changes while the host offers Computer Use, withdraws them when it can\'t tell, and on dispose', async () => {
		const { runtime, configuration, availability } = create();
		await availability.refresh();
		await availability.refresh();
		runtime.plugins = [computerUsePlugin(true)];
		await availability.refresh();
		runtime.managedSettings = turnedOff;
		await availability.refresh();
		const policyReadOnlyWhenAsked = configuration.availability.at(-1);
		await availability.refresh({ policy: true });
		runtime.managedSettings = { failClosed: true };
		await availability.refresh({ policy: true });
		runtime.managedSettings = noPolicy;
		await availability.refresh({ policy: true });
		runtime.managedSettings = new Error('timed out');
		await availability.refresh({ policy: true });
		runtime.managedSettings = noPolicy;
		await availability.refresh({ policy: true });
		runtime.managedSettings = undefined;
		await availability.refresh({ policy: true });
		runtime.managedSettings = noPolicy;
		await availability.refresh({ policy: true });
		runtime.plugins = new Error('connection closed');
		await availability.refresh();
		runtime.plugins = [computerUsePlugin(true)];
		await availability.refresh();
		runtime.offered = false;
		await availability.refresh();
		runtime.offered = true;
		await availability.refresh();
		availability.dispose();

		assert.deepStrictEqual({ policyReadOnlyWhenAsked, published: configuration.availability }, {
			policyReadOnlyWhenAsked: 'on',
			published: [
				'off',
				'on',
				// Policy: blocked, failing closed, failing, and needing a session
				'blocked',
				undefined,
				'on',
				undefined,
				'on',
				undefined,
				'on',
				// Plugins can't be listed
				undefined,
				'on',
				// Not offered: its setting can offer it
				'disabled',
				'on',
				// Disposed
				undefined,
			],
		});
	});

	test('while its setting doesn\'t offer Computer Use, publishes whether the organization allows enabling it, only from the local host', async () => {
		const published = async (change: (runtime: TestComputerUseRuntime) => void) => {
			const runtime = new TestComputerUseRuntime();
			runtime.offered = false;
			change(runtime);
			const { configuration, availability } = create(runtime);
			await availability.refresh();
			return configuration.availability.at(-1);
		};

		assert.deepStrictEqual({
			allowed: await published(() => { }),
			turnedOff: await published(runtime => runtime.managedSettings = turnedOff),
			// Without a known policy, nothing says that enabling it is allowed
			failingClosed: await published(runtime => runtime.managedSettings = { failClosed: true }),
			policyUnknown: await published(runtime => runtime.managedSettings = undefined),
			notLocal: await published(runtime => runtime.local = false),
		}, {
			allowed: 'disabled',
			turnedOff: 'blocked',
			failingClosed: undefined,
			policyUnknown: undefined,
			notLocal: undefined,
		});
	});

	test('reads an unknown policy again on the next refresh, as after a chat turn', async () => {
		async function publishedAfterUnknownPolicy(managedSettings: TestComputerUseRuntime['managedSettings']) {
			const runtime = new TestComputerUseRuntime();
			runtime.managedSettings = managedSettings;
			const { configuration, availability } = create(runtime);
			await availability.refresh({ policy: true });
			runtime.managedSettings = noPolicy;
			await availability.refresh();
			return configuration.availability;
		}

		assert.deepStrictEqual({
			failingClosed: await publishedAfterUnknownPolicy({ failClosed: true }),
			failing: await publishedAfterUnknownPolicy(new Error('timed out')),
			needingSession: await publishedAfterUnknownPolicy(undefined),
		}, {
			failingClosed: ['off'],
			failing: ['off'],
			needingSession: ['off'],
		});
	});

	test('turns Computer Use on once per request and only while it is off, answering through the published state', async () => {
		const { runtime, configuration, availability } = create();
		await availability.refresh();
		const nonce = configuration.turnOn();
		const keyAfterClaim = configuration.values[COMPUTER_USE_TURN_ON_REQUEST_KEY];
		await availability.refresh();
		const afterFirst = { calls: [...runtime.calls], published: [...configuration.availability] };

		runtime.plugins = [computerUsePlugin(false)];
		configuration.turnOn(nonce);
		await availability.refresh();
		const repeatedNonce = [...runtime.calls];

		runtime.managedSettings = turnedOff;
		configuration.turnOn();
		await availability.refresh();
		const whileBlocked = [...runtime.calls];

		configuration.updateRootConfig({ [COMPUTER_USE_TURN_ON_REQUEST_KEY]: { nonce: 7 } });
		const malformedKey = configuration.values[COMPUTER_USE_TURN_ON_REQUEST_KEY];
		await availability.refresh();

		assert.deepStrictEqual({ keyAfterClaim, afterFirst, repeatedNonce, whileBlocked, malformedKey, calls: runtime.calls, published: configuration.availability }, {
			keyAfterClaim: undefined,
			afterFirst: { calls: ['enable', 'reload'], published: ['off', 'on'] },
			repeatedNonce: ['enable', 'reload'],
			whileBlocked: ['enable', 'reload'],
			malformedKey: undefined,
			calls: ['enable', 'reload'],
			published: ['off', 'on', 'off', 'blocked'],
		});
	});

	test('reports a turn-on the runtime didn\'t apply by keeping the state off', async () => {
		const { runtime, configuration, availability } = create();
		runtime.enablePlugin = async () => {
			runtime.calls.push('enable');
		};
		configuration.turnOn();
		await availability.refresh();
		assert.deepStrictEqual({ calls: runtime.calls, published: configuration.availability }, {
			calls: ['enable'],
			published: ['off'],
		});
	});

	test('discards a turn-on request left from an earlier host lifetime', async () => {
		const configuration = store.add(new TestComputerUseConfiguration());
		configuration.values[COMPUTER_USE_TURN_ON_REQUEST_KEY] = { nonce: 'stale' };
		const { runtime, availability } = create(new TestComputerUseRuntime(), configuration);
		await availability.refresh();
		assert.deepStrictEqual({ key: configuration.values[COMPUTER_USE_TURN_ON_REQUEST_KEY], calls: runtime.calls, published: configuration.availability }, {
			key: undefined,
			calls: [],
			published: ['off'],
		});
	});
});
