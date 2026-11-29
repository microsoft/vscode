/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as DOM from '../../../../../../base/browser/dom.js';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { CancellationError } from '../../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { toDisposable } from '../../../../../../base/common/lifecycle.js';
import { observableValue } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IHoverService } from '../../../../../../platform/hover/browser/hover.js';
import { NullHoverService } from '../../../../../../platform/hover/test/browser/nullHoverService.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../../../platform/opener/common/opener.js';
import { getConnectorRowPresentation } from '../../../browser/aiCustomization/connectorPresentation.js';
import { CopilotConnectorConnectionStatus, CopilotConnectorConnectionStatusDetail, ICopilotConnector, ICopilotConnectorsService } from '../../../browser/aiCustomization/copilotConnectorsService.js';
import { EmbeddedConnectorDetail } from '../../../browser/aiCustomization/embeddedConnectorDetail.js';

function connector(connectionStatus: CopilotConnectorConnectionStatus, connectionStatusDetail?: CopilotConnectorConnectionStatusDetail): ICopilotConnector {
	return {
		name: 'mail',
		displayName: 'Mail',
		description: 'Search mail',
		tags: [],
		keywords: [],
		capabilities: [],
		representativeQueries: [],
		connectionStatus,
		connectionStatusDetail,
		scopes: [],
		mcpServers: [],
	};
}

suite('Connector presentation', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('maps connection and recovery states to the designed actions', () => {
		assert.deepStrictEqual([
			getConnectorRowPresentation(connector('unknown')),
			getConnectorRowPresentation(connector('connected')),
			getConnectorRowPresentation(connector('not_connected')),
			getConnectorRowPresentation(connector('pending')),
			getConnectorRowPresentation(connector('error', 'sign_in_required')),
			getConnectorRowPresentation(connector('error', 'review_required')),
			getConnectorRowPresentation(connector('error', 'retryable_error')),
			getConnectorRowPresentation(connector('error', 'unavailable')),
		], [
			{ statusLabel: 'Connection status not checked', statusIcon: 'info', action: 'check', actionLabel: 'Check Connection' },
			{ statusLabel: 'Connected', statusIcon: 'connected', action: 'more' },
			{ statusLabel: 'Not connected', action: 'connect', actionLabel: 'Connect' },
			{ statusLabel: 'Connection pending', statusIcon: 'pending', action: 'retry', actionLabel: 'Try Again' },
			{ statusLabel: 'Sign in required', statusIcon: 'attention', action: 'sign_in', actionLabel: 'Sign in' },
			{ statusLabel: 'Review required', statusIcon: 'attention', action: 'review', actionLabel: 'Review' },
			{ statusLabel: 'Connection failed', statusIcon: 'error', action: 'retry', actionLabel: 'Try Again' },
			{ statusLabel: 'Currently unavailable', statusIcon: 'info' },
		]);
	});

	test('detail displays recovery states and does not offer an action when unavailable', () => {
		const container = DOM.append(document.body, DOM.$('.connector-detail-test'));
		disposables.add(toDisposable(() => container.remove()));
		const service = new class extends mock<ICopilotConnectorsService>() {
			override readonly onDidChange = Event.None;
		}();
		const detail = disposables.add(new EmbeddedConnectorDetail(
			container, () => { }, service, new class extends mock<INotificationService>() { }(), new class extends mock<IOpenerService>() { }(), NullHoverService,
		));
		const states = [
			connector('pending'),
			connector('error', 'sign_in_required'),
			connector('error', 'review_required'),
			connector('error', 'retryable_error'),
			connector('error', 'unavailable'),
		];
		const presentations = states.map(state => {
			detail.setInput(state);
			return {
				status: container.querySelector('.connector-detail-facts .embedded-detail-fact-value')?.textContent,
				action: container.querySelector('.embedded-detail-title-actions .monaco-button')?.textContent,
			};
		});

		assert.deepStrictEqual(presentations, [
			{ status: 'Connection pending', action: 'Try Again' },
			{ status: 'Sign in required', action: 'Sign in' },
			{ status: 'Review required', action: 'Review' },
			{ status: 'Connection failed', action: 'Try Again' },
			{ status: 'Currently unavailable', action: undefined },
		]);
	});

	test('detail displays live Connector errors without replacing its action', () => {
		const container = DOM.append(document.body, DOM.$('.connector-detail-test'));
		disposables.add(toDisposable(() => container.remove()));
		const service = new class extends mock<ICopilotConnectorsService>() {
			override readonly onDidChange = Event.None;
		}();
		const detail = disposables.add(new EmbeddedConnectorDetail(
			container, () => { }, service, new class extends mock<INotificationService>() { }(), new class extends mock<IOpenerService>() { }(), NullHoverService,
		));
		const error = observableValue<string | undefined>('connectorError', undefined);
		detail.setInput(connector('connected'), error);
		const button = container.querySelector('.embedded-detail-title-actions .monaco-button');
		const read = () => ({
			message: container.querySelector('.mcp-detail-diagnostic-message')?.textContent,
			display: container.querySelector<HTMLElement>('.mcp-detail-diagnostic-section')?.style.display,
			sameButton: container.querySelector('.embedded-detail-title-actions .monaco-button') === button,
		});
		const initial = read();
		error.set('Disconnect and reconnect Mail', undefined);
		const failed = read();
		error.set(undefined, undefined);
		const recovered = read();
		detail.clearInput();
		error.set('Stale error', undefined);
		assert.deepStrictEqual({ initial, failed, recovered, cleared: read() }, {
			initial: { message: '', display: 'none', sameButton: true },
			failed: { message: 'Disconnect and reconnect Mail', display: '', sameButton: true },
			recovered: { message: '', display: 'none', sameButton: true },
			cleared: { message: '', display: 'none', sameButton: false },
		});
	});

	test('detail links the connector homepage and Copilot Connectors source', async () => {
		const homepageUrl = 'https://amplitude.com/a%2Fb?query=x%26y';
		const container = DOM.append(document.body, DOM.$('.connector-detail-test'));
		disposables.add(toDisposable(() => container.remove()));
		const service = new class extends mock<ICopilotConnectorsService>() {
			override readonly onDidChange = Event.None;
		}();
		const opened: string[] = [];
		const opener = new class extends mock<IOpenerService>() {
			override async open(resource: URI | string): Promise<boolean> {
				opened.push(typeof resource === 'string' ? resource : resource.toString(true));
				return true;
			}
		}();
		const detail = disposables.add(new EmbeddedConnectorDetail(
			container, () => { }, service, new class extends mock<INotificationService>() { }(), opener, NullHoverService,
		));
		detail.setInput({
			...connector('connected'),
			displayName: 'Amplitude',
			homepage: homepageUrl,
			author: { name: 'GitHub' },
		});
		const getHomepage = () => [...container.querySelectorAll<HTMLElement>('.connector-detail-facts .embedded-detail-fact-row')]
			.find(row => row.querySelector('.embedded-detail-fact-label')?.textContent === 'Homepage')
			?.querySelector<HTMLAnchorElement>('a');
		const homepage = getHomepage();
		const source = [...container.querySelectorAll<HTMLElement>('.connector-detail-facts .embedded-detail-fact-row')]
			.find(row => row.querySelector('.embedded-detail-fact-label')?.textContent === 'Source')
			?.querySelector<HTMLAnchorElement>('a');
		homepage?.click();
		source?.click();
		await timeout(0);
		const initial = {
			name: container.querySelector('.embedded-detail-name')?.textContent,
			headerLink: container.querySelector('.embedded-detail-name-row a'),
			homepage: homepage?.textContent,
			homepageHref: homepage?.getAttribute('href'),
			homepageTabIndex: homepage?.tabIndex,
			source: source?.textContent,
			sourceHref: source?.getAttribute('href'),
			opened,
		};
		detail.setInput({ ...connector('connected'), author: { name: 'GitHub', url: URI.parse('https://github.com/') } });
		const withoutHomepage = getHomepage();
		detail.clearInput();
		const cleared = getHomepage();

		const sourceUrl = 'https://docs.github.com/en/copilot/concepts/customizations/copilot-connectors';
		assert.deepStrictEqual({ initial, withoutHomepage, cleared }, {
			initial: {
				name: 'Amplitude',
				headerLink: null,
				homepage: homepageUrl,
				homepageHref: homepageUrl,
				homepageTabIndex: 0,
				source: 'Copilot Connectors',
				sourceHref: sourceUrl,
				opened: [homepageUrl, sourceUrl],
			},
			withoutHomepage: undefined,
			cleared: undefined,
		});
	});

	test('detail fact links share a stable hover group isolated from other details', () => {
		const container = DOM.append(document.body, DOM.$('.connector-detail-test'));
		disposables.add(toDisposable(() => container.remove()));
		const service = new class extends mock<ICopilotConnectorsService>() {
			override readonly onDidChange = Event.None;
		}();
		const groups: (string | undefined)[] = [];
		const hoverService = new class extends mock<IHoverService>() {
			override setupDelayedHover(...args: Parameters<IHoverService['setupDelayedHover']>) {
				groups.push(args[2]?.groupId);
				return toDisposable(() => { });
			}
		}();
		const createDetail = () => disposables.add(new EmbeddedConnectorDetail(
			container, () => { }, service, new class extends mock<INotificationService>() { }(), new class extends mock<IOpenerService>() { }(), hoverService,
		));
		const input = { ...connector('connected'), homepage: 'https://example.com/' };
		const detail = createDetail();
		detail.setInput(input);
		const initial = groups.splice(0);
		detail.setInput(input);
		const rerendered = groups.splice(0);
		createDetail().setInput(input);
		const other = groups.splice(0);

		assert.deepStrictEqual({
			initialCount: initial.length,
			grouped: !!initial[0] && initial.every(group => group === initial[0]),
			stable: rerendered,
			otherCount: other.length,
			isolated: !!other[0] && other[0] !== initial[0] && other.every(group => group === other[0]),
		}, {
			initialCount: 2,
			grouped: true,
			stable: initial,
			otherCount: 2,
			isolated: true,
		});
	});

	test('detail shows disconnecting progress until the disconnect request completes', async () => {
		const container = DOM.append(document.body, DOM.$('.connector-detail-test'));
		disposables.add(toDisposable(() => container.remove()));
		const change = disposables.add(new Emitter<void>());
		const result = new DeferredPromise<void>();
		let connectors: readonly ICopilotConnector[] = [connector('connected')];
		const service = new class extends mock<ICopilotConnectorsService>() {
			override readonly onDidChange = change.event;
			override get connectors() { return connectors; }
			override async disconnect(): Promise<void> {
				await result.p;
			}
			override async getConnectors(): Promise<readonly ICopilotConnector[]> {
				return connectors;
			}
		}();
		const detail = disposables.add(new EmbeddedConnectorDetail(
			container, () => { }, service, new class extends mock<INotificationService>() { }(), new class extends mock<IOpenerService>() { }(), NullHoverService,
		));
		const snapshot = () => {
			const button = container.querySelector<HTMLElement>('.embedded-detail-title-actions .monaco-button');
			return {
				status: container.querySelector('.connector-detail-facts .embedded-detail-fact-value')?.textContent,
				action: button?.textContent,
				disabled: button?.getAttribute('aria-disabled'),
				busy: button?.getAttribute('aria-busy') ?? null,
			};
		};
		detail.setInput(connectors[0]);
		container.querySelector<HTMLElement>('.embedded-detail-title-actions .monaco-button')?.click();
		const pending = snapshot();
		change.fire();
		const pendingAfterChange = snapshot();
		connectors = [connector('not_connected')];
		result.complete();
		await result.p;
		await timeout(0);

		assert.deepStrictEqual([pending, pendingAfterChange, snapshot()], [
			{ status: 'Disconnecting', action: 'Disconnecting...', disabled: 'true', busy: 'true' },
			{ status: 'Disconnecting', action: 'Disconnecting...', disabled: 'true', busy: 'true' },
			{ status: 'Not connected', action: 'Connect', disabled: 'false', busy: null },
		]);
	});

	for (const action of ['connect', 'disconnect'] as const) {
		test(`detail preserves ${action} while authorization temporarily invalidates the catalog`, async () => {
			const container = DOM.append(document.body, DOM.$('.connector-detail-test'));
			disposables.add(toDisposable(() => container.remove()));
			const change = disposables.add(new Emitter<void>());
			const authorization = new DeferredPromise<void>();
			let connectors: readonly ICopilotConnector[] = [connector(action === 'connect' ? 'not_connected' : 'connected')];
			let known = true;
			let actionToken: CancellationToken | undefined;
			let closed = 0;
			const run = async (token: CancellationToken) => {
				actionToken = token;
				connectors = [];
				known = false;
				change.fire();
				await authorization.p;
				if (token.isCancellationRequested) {
					throw new CancellationError();
				}
				connectors = [connector(action === 'connect' ? 'connected' : 'not_connected')];
				known = true;
				change.fire();
			};
			const service = new class extends mock<ICopilotConnectorsService>() {
				override readonly onDidChange = change.event;
				override get connectors() { return connectors; }
				override get connectionStateKnown() { return known; }
				override connect(_name: string, token: CancellationToken) { return run(token); }
				override disconnect(_name: string, token: CancellationToken) { return run(token); }
				override async getConnectors() { return connectors; }
			}();
			const detail = disposables.add(new EmbeddedConnectorDetail(
				container, () => { closed++; }, service, new class extends mock<INotificationService>() { }(), new class extends mock<IOpenerService>() { }(), NullHoverService,
			));
			detail.setInput(connectors[0]);
			container.querySelector<HTMLElement>('.embedded-detail-title-actions .monaco-button')?.click();
			const pending = { closed, cancelled: actionToken?.isCancellationRequested };
			await authorization.complete();
			await timeout(0);
			assert.deepStrictEqual({
				pending, closed, name: container.querySelector('.embedded-detail-name')?.textContent,
				status: container.querySelector('.connector-detail-facts .embedded-detail-fact-value')?.textContent,
			}, {
				pending: { closed: 0, cancelled: false }, closed: 0, name: 'Mail',
				status: action === 'connect' ? 'Connected' : 'Not connected',
			});
		});
	}

	test('detail closes after a cancelled action leaves its catalog unavailable', async () => {
		const container = DOM.append(document.body, DOM.$('.connector-detail-test'));
		disposables.add(toDisposable(() => container.remove()));
		const change = disposables.add(new Emitter<void>());
		const result = new DeferredPromise<void>();
		let connectors: readonly ICopilotConnector[] = [connector('connected')];
		let closed = 0;
		const service = new class extends mock<ICopilotConnectorsService>() {
			override readonly onDidChange = change.event;
			override get connectors() { return connectors; }
			override readonly connectionStateKnown = false;
			override async disconnect() {
				connectors = [];
				change.fire();
				await result.p;
			}
		}();
		const detail = disposables.add(new EmbeddedConnectorDetail(
			container, () => { closed++; }, service, new class extends mock<INotificationService>() { }(), new class extends mock<IOpenerService>() { }(), NullHoverService,
		));
		detail.setInput(connectors[0]);
		container.querySelector<HTMLElement>('.embedded-detail-title-actions .monaco-button')?.click();
		const closedWhilePending = closed;
		await result.error(new CancellationError());
		await timeout(0);
		assert.deepStrictEqual({ closedWhilePending, closed, name: container.querySelector('.embedded-detail-name')?.textContent }, {
			closedWhilePending: 0, closed: 1, name: '',
		});
	});

	test('disposing detail cancels an in-flight connector consent action', async () => {
		const container = DOM.append(document.body, DOM.$('.connector-detail-test'));
		disposables.add(toDisposable(() => container.remove()));
		const result = new DeferredPromise<void>();
		let actionToken: CancellationToken | undefined;
		const service = new class extends mock<ICopilotConnectorsService>() {
			override readonly onDidChange = Event.None;
			override async connect(_name: string, token: CancellationToken): Promise<void> {
				actionToken = token;
				await result.p;
			}
		}();
		const detail = disposables.add(new EmbeddedConnectorDetail(
			container, () => { }, service, new class extends mock<INotificationService>() { }(), new class extends mock<IOpenerService>() { }(), NullHoverService,
		));
		detail.setInput(connector('not_connected'));
		container.querySelector<HTMLElement>('.embedded-detail-title-actions .monaco-button')?.click();
		detail.dispose();
		result.complete();
		await result.p;

		assert.deepStrictEqual({ started: actionToken !== undefined, cancelled: actionToken?.isCancellationRequested }, { started: true, cancelled: true });
	});

	test('an earlier retry cannot replace a newly selected connector', async () => {
		const container = DOM.append(document.body, DOM.$('.connector-detail-test'));
		disposables.add(toDisposable(() => container.remove()));
		const result = new DeferredPromise<readonly ICopilotConnector[]>();
		const service = new class extends mock<ICopilotConnectorsService>() {
			override readonly onDidChange = Event.None;
			override async connect(): Promise<void> { }
			override getConnectors(): Promise<readonly ICopilotConnector[]> {
				return result.p;
			}
		}();
		const detail = disposables.add(new EmbeddedConnectorDetail(
			container, () => { }, service, new class extends mock<INotificationService>() { }(), new class extends mock<IOpenerService>() { }(), NullHoverService,
		));
		detail.setInput(connector('pending'));
		container.querySelector<HTMLElement>('.embedded-detail-title-actions .monaco-button')?.click();
		await timeout(0);
		detail.setInput({ ...connector('not_connected'), name: 'calendar', displayName: 'Calendar' });
		result.complete([{ ...connector('connected'), displayName: 'Updated Mail' }]);
		await result.p;
		await timeout(0);

		assert.strictEqual(container.querySelector('.embedded-detail-name')?.textContent, 'Calendar');
	});

	test('detail closes when the selected connector leaves the current account catalog', () => {
		const container = DOM.append(document.body, DOM.$('.connector-detail-test'));
		disposables.add(toDisposable(() => container.remove()));
		const change = disposables.add(new Emitter<void>());
		let connectors: readonly ICopilotConnector[] = [connector('connected')];
		const service = new class extends mock<ICopilotConnectorsService>() {
			override readonly onDidChange = change.event;
			override get connectors() { return connectors; }
		}();
		let invalidations = 0;
		const detail = disposables.add(new EmbeddedConnectorDetail(
			container, () => invalidations++, service, new class extends mock<INotificationService>() { }(), new class extends mock<IOpenerService>() { }(), NullHoverService,
		));
		detail.setInput(connectors[0]);

		connectors = [];
		change.fire();

		assert.deepStrictEqual({
			invalidations,
			name: container.querySelector('.embedded-detail-name')?.textContent,
			action: container.querySelector('.embedded-detail-title-actions .monaco-button')?.textContent,
			empty: container.querySelector('.embedded-detail-empty')?.textContent,
		}, {
			invalidations: 1,
			name: '',
			action: undefined,
			empty: 'No connector selected.',
		});
	});
});
