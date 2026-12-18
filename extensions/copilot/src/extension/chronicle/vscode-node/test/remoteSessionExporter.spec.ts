/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import type { IAuthenticationService } from '../../../../platform/authentication/common/authentication';
import type { ICopilotTokenManager } from '../../../../platform/authentication/common/copilotTokenManager';
import { NullChatDebugFileLoggerService } from '../../../../platform/chat/common/chatDebugFileLoggerService';
import type { IChatSessionService } from '../../../../platform/chat/common/chatSessionService';
import type { ISessionStore } from '../../../../platform/chronicle/common/sessionStore';
import { DefaultsOnlyConfigurationService } from '../../../../platform/configuration/common/defaultsOnlyConfigurationService';
import { InMemoryConfigurationService } from '../../../../platform/configuration/test/common/inMemoryConfigurationService';
import type { IVSCodeExtensionContext } from '../../../../platform/extContext/common/extensionContext';
import type { IGitService } from '../../../../platform/git/common/gitService';
import type { IGithubRepositoryService } from '../../../../platform/github/common/githubService';
import type { IFetcherService } from '../../../../platform/networking/common/fetcherService';
import { CopilotChatAttr, GenAiAttr, GenAiOperationName } from '../../../../platform/otel/common/genAiAttributes';
import type { ICompletedSpanData, IOTelService } from '../../../../platform/otel/common/otelService';
import { NullExperimentationService } from '../../../../platform/telemetry/common/nullExperimentationService';
import { NullTelemetryService } from '../../../../platform/telemetry/common/nullTelemetryService';
import { mock } from '../../../../util/common/test/simpleMock';
import { CancellationToken } from '../../../../util/vs/base/common/cancellation';
import { Emitter, Event } from '../../../../util/vs/base/common/event';
import { DisposableStore, toDisposable } from '../../../../util/vs/base/common/lifecycle';
import { URI } from '../../../../util/vs/base/common/uri';
import { CloudSessionIdStore } from '../../node/cloudSessionIdStore';
import { RemoteSessionExporter, SAFETY_INTERVAL_MS } from '../remoteSessionExporter';

const vscodeStubs = vi.hoisted(() => ({
	telemetryEnabled: true,
	onDidChangeTelemetryEnabled: vi.fn(),
	registerCommand: vi.fn(() => ({ dispose() { } })),
}));

vi.mock('vscode', async importOriginal => {
	const vscode = await importOriginal<typeof import('vscode')>();
	return {
		...vscode,
		env: {
			...vscode.env,
			get isTelemetryEnabled() { return vscodeStubs.telemetryEnabled; },
			onDidChangeTelemetryEnabled: vscodeStubs.onDidChangeTelemetryEnabled,
		},
		commands: { ...vscode.commands, registerCommand: vscodeStubs.registerCommand },
		workspace: { ...vscode.workspace, onDidChangeConfiguration: () => ({ dispose() { } }) },
	};
});

/**
 * Focused tests for the early-return safety re-arm in `_flushBatch`.
 *
 * The full RemoteSessionExporter has ~13 service dependencies, so these tests
 * bypass the constructor with `Object.create` and only seed the private fields
 * that the early-return paths touch. We assert that `_scheduleFlush` is invoked
 * with `SAFETY_INTERVAL_MS` so buffered work is guaranteed to be retried once
 * the breaker / rate-limit window elapses, even if no further spans arrive.
 */

interface ExporterStubs {
	scheduleFlush: ReturnType<typeof vi.fn>;
	cancelProbe: ReturnType<typeof vi.fn>;
}

function makeStubExporter(opts: {
	breakerOpen?: boolean;
	rateLimited?: boolean;
	bufferLength?: number;
	hasConsent?: boolean;
}): { exporter: RemoteSessionExporter; stubs: ExporterStubs } {
	const scheduleFlush = vi.fn();
	const cancelProbe = vi.fn();

	const exporter = Object.create(RemoteSessionExporter.prototype) as RemoteSessionExporter;
	const fields = exporter as unknown as {
		_isFlushing: boolean;
		_syncConsent: { value: { token: CancellationToken } | undefined };
		_eventBuffer: { chatSessionId: string; event: { type: string } }[];
		_circuitBreaker: { canRequest: () => boolean; cancelProbe: () => void };
		_cloudClient: { isRateLimited: () => boolean };
		_scheduleFlush: (intervalMs: number, kind: 'fast' | 'safety') => void;
	};

	fields._isFlushing = false;
	fields._syncConsent = { value: opts.hasConsent === false ? undefined : { token: CancellationToken.None } };
	fields._eventBuffer = Array.from({ length: opts.bufferLength ?? 1 }, (_, i) => ({
		chatSessionId: `s${i}`,
		event: { type: 'assistant.message' },
	}));
	fields._circuitBreaker = {
		canRequest: () => !opts.breakerOpen,
		cancelProbe,
	};
	fields._cloudClient = {
		isRateLimited: () => !!opts.rateLimited,
	};
	fields._scheduleFlush = scheduleFlush;

	return { exporter, stubs: { scheduleFlush, cancelProbe } };
}

async function invokeFlushBatch(exporter: RemoteSessionExporter): Promise<void> {
	await (exporter as unknown as { _flushBatch: () => Promise<void> })._flushBatch();
}

describe('RemoteSessionExporter._flushBatch early-return safety re-arm', () => {
	it('arms a safety-cadence flush when the circuit breaker is open', async () => {
		const { exporter, stubs } = makeStubExporter({ breakerOpen: true });

		await invokeFlushBatch(exporter);

		expect(stubs.scheduleFlush).toHaveBeenCalledTimes(1);
		expect(stubs.scheduleFlush).toHaveBeenCalledWith(SAFETY_INTERVAL_MS, 'safety');
	});

	describe('RemoteSessionExporter telemetry consent', () => {
		it('discards queued work and refuses reindex when telemetry is turned off', async () => {
			const store = new DisposableStore();
			vi.useFakeTimers();
			try {
				const telemetryChanged = store.add(new Emitter<boolean>());
				vscodeStubs.telemetryEnabled = true;
				vscodeStubs.onDidChangeTelemetryEnabled.mockImplementation(telemetryChanged.event);
				vi.mocked(vscode.commands.registerCommand).mockClear();
				const load = vi.spyOn(CloudSessionIdStore.prototype, 'load').mockResolvedValue(undefined);
				store.add(toDisposable(() => load.mockRestore()));
				const spans = store.add(new Emitter<ICompletedSpanData>());
				const defaults = store.add(new DefaultsOnlyConfigurationService());
				const config = store.add(new InMemoryConfigurationService(defaults));
				await config.setNonExtensionConfig('chat.sessionSync.enabled', true);
				const getCopilotToken = vi.fn<ICopilotTokenManager['getCopilotToken']>().mockRejectedValue(new Error('No token in unit test'));
				const exporter = store.add(new RemoteSessionExporter(
					new class extends mock<IOTelService>() { override onDidCompleteSpan = spans.event; }(),
					new class extends mock<IChatSessionService>() { override onDidDisposeChatSession = Event.None; }(),
					new class extends mock<ICopilotTokenManager>() { override getCopilotToken = getCopilotToken; }(),
					new (mock<IAuthenticationService>())(),
					new (mock<IGitService>())(),
					new (mock<IGithubRepositoryService>())(),
					config,
					new NullExperimentationService(),
					new NullTelemetryService(),
					new (mock<IFetcherService>())(),
					new (mock<ISessionStore>())(),
					new class extends mock<IVSCodeExtensionContext>() { override globalStorageUri = URI.file('/unused-session-sync-test'); }(),
					new NullChatDebugFileLoggerService(),
				));
				const span: ICompletedSpanData = {
					name: 'chat turn', traceId: 'trace', spanId: 'span', startTime: 0, endTime: 1, events: [], status: { code: 0 },
					attributes: { [CopilotChatAttr.CHAT_SESSION_ID]: 'session', [GenAiAttr.OPERATION_NAME]: GenAiOperationName.INVOKE_AGENT },
				};
				spans.fire(span);
				await Promise.resolve();
				expect(vi.getTimerCount()).toBe(1);

				vscodeStubs.telemetryEnabled = false;
				telemetryChanged.fire(false);
				spans.fire(span);
				getCopilotToken.mockClear();
				const reindex = vi.mocked(vscode.commands.registerCommand).mock.calls.find(([id]) => id === 'github.copilot.sessionSync.reindex')?.[1];
				const result = await reindex?.(vi.fn(), CancellationToken.None);
				expect({
					registered: !!reindex,
					result,
					state: exporter.syncState,
					timers: vi.getTimerCount(),
					authRequests: getCopilotToken.mock.calls.length,
				}).toEqual({ registered: true, result: undefined, state: { kind: 'disabled-by-telemetry' }, timers: 0, authRequests: 0 });
			} finally {
				store.dispose();
				vi.useRealTimers();
			}
		});
	});

	it('arms a safety-cadence flush when the client is rate-limited', async () => {
		const { exporter, stubs } = makeStubExporter({ rateLimited: true });

		await invokeFlushBatch(exporter);

		expect(stubs.scheduleFlush).toHaveBeenCalledTimes(1);
		expect(stubs.scheduleFlush).toHaveBeenCalledWith(SAFETY_INTERVAL_MS, 'safety');
		// Probe slot consumed by canRequest() must be released.
		expect(stubs.cancelProbe).toHaveBeenCalledTimes(1);
	});

	it('does not arm a flush when the buffer is empty (benign no-op)', async () => {
		const { exporter, stubs } = makeStubExporter({ bufferLength: 0 });

		await invokeFlushBatch(exporter);

		expect(stubs.scheduleFlush).not.toHaveBeenCalled();
	});

	it('does not retry buffered events after sync consent is revoked', async () => {
		const { exporter, stubs } = makeStubExporter({ breakerOpen: true, hasConsent: false });

		await invokeFlushBatch(exporter);

		expect(stubs.scheduleFlush).not.toHaveBeenCalled();
	});
});
