/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isEqual } from '../../../../../../base/common/resources.js';
import { Schemas } from '../../../../../../base/common/network.js';
import { URI } from '../../../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../../../nls.js';
import type { AgentHostNextActionPredictionCommandRequest, AgentHostNextActionPredictionExportPart, IAgentHostNextActionPredictionCommandResults } from '../../../../../../platform/agentHost/common/agentHostNextActionPrediction.js';
import type { IAgentHostResourceUriMapper } from '../../../../../../platform/agentHost/common/agentHostUri.js';
import { Action2, registerAction2 } from '../../../../../../platform/actions/common/actions.js';
import { IClipboardService } from '../../../../../../platform/clipboard/common/clipboardService.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IDefaultAccountService } from '../../../../../../platform/defaultAccount/common/defaultAccount.js';
import { IFileService } from '../../../../../../platform/files/common/files.js';
import { ServicesAccessor } from '../../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService, Severity } from '../../../../../../platform/notification/common/notification.js';
import { IProgressService, ProgressLocation } from '../../../../../../platform/progress/common/progress.js';
import { IQuickInputService, type IQuickPickItem } from '../../../../../../platform/quickinput/common/quickInput.js';
import { Registry } from '../../../../../../platform/registry/common/platform.js';
import { IEditorService } from '../../../../../services/editor/common/editorService.js';
import { Extensions as OutputExtensions, IOutputChannelRegistry, IOutputService, isSingleSourceOutputChannelDescriptor } from '../../../../../services/output/common/output.js';
import { IChatWidgetService } from '../../chat.js';
import { agentHostNextActionPredictionRegistry, NextActionPredictionServedContext, type IAgentHostNextActionPredictionBinding } from './agentHostNextActionPredictionRegistry.js';

// The 0.6.7 extension's commands, which the runtime now runs (CLIENTS.md 6.11): "Check This Session Now" asks the
// runtime to `suggest`; "Show Log", "Export Logs to Share", "Show Local Telemetry Report" and "Connect GitHub" call its
// methods of the same names; "Set Intention" and "Open Settings" open the settings that write the runtime's options.
// They show while the runtime serves a session here, as 0.6.7's showed while it ran.

const category = localize2('nextActionPrediction.category', "Next Action Prediction");
const whenServed = NextActionPredictionServedContext;

export type NextActionPredictionCheckNowResult = 'requested' | 'noSession' | 'notServed';

/** Asks the runtime for a suggestion for the session `resource` shows now, as 0.6.7's manual trigger did. */
export function checkNextActionPredictionNow(resource: URI | undefined): NextActionPredictionCheckNowResult {
	if (!resource) {
		return 'noSession';
	}
	const binding = agentHostNextActionPredictionRegistry.forResource(resource);
	if (!binding?.connection.nextActionPrediction || !agentHostNextActionPredictionRegistry.isServed(resource)) {
		return 'notServed';
	}
	void binding.connection.nextActionPrediction.suggest(URI.parse(binding.chat), {}).catch(() => undefined);
	return 'requested';
}

registerAction2(class CheckNextActionPredictionNowAction extends Action2 {
	constructor() {
		super({
			id: 'chat.nextActionPrediction.checkNow',
			title: localize2('nextActionPrediction.checkNow', "Check This Session Now"),
			category,
			f1: true,
			precondition: whenServed,
		});
	}

	run(accessor: ServicesAccessor, resource?: URI): void {
		const target = URI.isUri(resource) ? resource : accessor.get(IChatWidgetService).lastFocusedWidget?.viewModel?.sessionResource;
		const result = checkNextActionPredictionNow(target);
		if (result !== 'requested') {
			accessor.get(INotificationService).info(result === 'noSession'
				? localize('nextActionPrediction.checkNow.noSession', "Next Action Prediction: open an agent session first.")
				: localize('nextActionPrediction.checkNow.notServed', "Next Action Prediction doesn't serve this session: it serves Copilot sessions in the agent host."));
		}
	}
});

registerAction2(class SetNextActionPredictionIntentionAction extends Action2 {
	constructor() {
		super({
			id: 'chat.nextActionPrediction.setIntention',
			title: localize2('nextActionPrediction.setIntention', "Set Intention"),
			category,
			f1: true,
			precondition: whenServed,
		});
	}

	run(accessor: ServicesAccessor): Promise<unknown> {
		return accessor.get(ICommandService).executeCommand('workbench.action.openSettings', 'chat.nextActionPrediction.intention');
	}
});

registerAction2(class OpenNextActionPredictionSettingsAction extends Action2 {
	constructor() {
		super({
			id: 'chat.nextActionPrediction.openSettings',
			title: localize2('nextActionPrediction.openSettings', "Open Settings"),
			category,
			f1: true,
		});
	}

	run(accessor: ServicesAccessor): Promise<unknown> {
		return accessor.get(ICommandService).executeCommand('workbench.action.openSettings', 'chat.nextActionPrediction');
	}
});

/** The session a command runs for: the one `resource` or the focused chat shows, when the runtime serves it, else any it serves here. */
export function nextActionPredictionCommandTarget(resource: URI | undefined): IAgentHostNextActionPredictionBinding | undefined {
	const registry = agentHostNextActionPredictionRegistry;
	const binding = resource && registry.isServed(resource) ? registry.forResource(resource) : registry.anyServed();
	return binding?.connection.nextActionPrediction ? binding : undefined;
}

interface ICommandServices {
	readonly notificationService: INotificationService;
	readonly chatWidgetService: IChatWidgetService;
}

function commandServices(accessor: ServicesAccessor): ICommandServices {
	return { notificationService: accessor.get(INotificationService), chatWidgetService: accessor.get(IChatWidgetService) };
}

/** Runs one of 0.6.7's commands in the runtime for the session a command targets; tells the user when there is none. */
async function runNextActionPredictionCommand<K extends keyof IAgentHostNextActionPredictionCommandResults>({ notificationService, chatWidgetService }: ICommandServices, command: K, extra: Omit<AgentHostNextActionPredictionCommandRequest, 'command'> = {}): Promise<{ readonly binding: IAgentHostNextActionPredictionBinding; readonly result: IAgentHostNextActionPredictionCommandResults[K] } | undefined> {
	const binding = nextActionPredictionCommandTarget(chatWidgetService.lastFocusedWidget?.viewModel?.sessionResource);
	const request: AgentHostNextActionPredictionCommandRequest = { command, ...extra };
	const result = binding && await binding.connection.nextActionPrediction!.command(URI.parse(binding.chat), request);
	if (!binding || !result) {
		notificationService.info(localize('nextActionPrediction.command.notServed', "Next Action Prediction: open a Copilot session in the agent host first."));
		return undefined;
	}
	return { binding, result: result as IAgentHostNextActionPredictionCommandResults[K] };
}

const LOG_CHANNEL_ID = 'nextActionPrediction.log';
const LOG_CHANNEL_LABEL = localize('nextActionPrediction.log.label', "Next Action Prediction");

/**
 * The runtime's log in the Output view, as 0.6.7 showed its log channel: the log file itself where the window can read
 * it, which follows what the runtime writes, else the text the runtime returned.
 */
export async function showNextActionPredictionLog(log: IAgentHostNextActionPredictionCommandResults['getLog'], uris: IAgentHostResourceUriMapper, outputService: IOutputService, fileService: IFileService): Promise<void> {
	const registry = Registry.as<IOutputChannelRegistry>(OutputExtensions.OutputChannels);
	const file = log.path ? uris.fromAgentHost(URI.file(log.path)) : undefined;
	const live = file && await fileService.exists(file).catch(() => false) ? file : undefined;
	const current = registry.getChannel(LOG_CHANNEL_ID);
	const source = current && isSingleSourceOutputChannelDescriptor(current) ? current.source.resource : undefined;
	if (current && (live ? !isEqual(source, live) : !!source)) {
		registry.removeChannel(LOG_CHANNEL_ID);
	}
	if (!registry.getChannel(LOG_CHANNEL_ID)) {
		registry.registerChannel(live
			? { id: LOG_CHANNEL_ID, label: LOG_CHANNEL_LABEL, log: true, source: { resource: live } }
			: { id: LOG_CHANNEL_ID, label: LOG_CHANNEL_LABEL, log: false, languageId: 'log' });
	}
	if (!live) {
		outputService.getChannel(LOG_CHANNEL_ID)?.replace(log.text);
	}
	await outputService.showChannel(LOG_CHANNEL_ID);
}

registerAction2(class ShowNextActionPredictionLogAction extends Action2 {
	constructor() {
		super({
			id: 'chat.nextActionPrediction.showLog',
			title: localize2('nextActionPrediction.showLog', "Show Log"),
			category,
			f1: true,
			precondition: whenServed,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const outputService = accessor.get(IOutputService);
		const fileService = accessor.get(IFileService);
		const ran = await runNextActionPredictionCommand(commandServices(accessor), 'getLog');
		if (ran) {
			await showNextActionPredictionLog(ran.result, ran.binding.connection.resourceUris, outputService, fileService);
		}
	}
});

/** 0.6.7's export parts, in its order, with which it picked by default. */
const exportParts: readonly (IQuickPickItem & { readonly part: AgentHostNextActionPredictionExportPart })[] = [
	{ part: 'decisions', label: localize('nextActionPrediction.export.decisions', "Decisions"), detail: localize('nextActionPrediction.export.decisions.detail', "Each decision: its full prompt, raw output, actions, timing and tokens"), picked: true },
	{ part: 'calls', label: localize('nextActionPrediction.export.calls', "Other model calls"), detail: localize('nextActionPrediction.export.calls.detail', "Summaries and taste distillation: prompt, output, tokens"), picked: true },
	{ part: 'transcripts', label: localize('nextActionPrediction.export.transcripts', "Session transcripts"), detail: localize('nextActionPrediction.export.transcripts.detail', "The events NAP read from each session it decided on"), picked: true },
	{ part: 'outcomes', label: localize('nextActionPrediction.export.outcomes', "Outcomes"), detail: localize('nextActionPrediction.export.outcomes.detail', "What you did with each reply, steer and digest"), picked: true },
	{ part: 'samples', label: localize('nextActionPrediction.export.samples', "Samples"), detail: localize('nextActionPrediction.export.samples.detail', "Each reply and steer with its prompt, response, what you did with it and when"), picked: true },
	{ part: 'telemetry', label: localize('nextActionPrediction.export.telemetry', "Telemetry"), detail: localize('nextActionPrediction.export.telemetry.detail', "The local telemetry events"), picked: true },
	{ part: 'activity', label: localize('nextActionPrediction.export.activity', "VS Code activity"), detail: localize('nextActionPrediction.export.activity.detail', "What you did in VS Code, and its summaries"), picked: true },
	{ part: 'state', label: localize('nextActionPrediction.export.state', "Digests and session state"), detail: localize('nextActionPrediction.export.state.detail', "Each session's digests, planned steps and open suggestion"), picked: true },
	{ part: 'memory', label: localize('nextActionPrediction.export.memory', "Memory and taste"), detail: localize('nextActionPrediction.export.memory.detail', "The taste guide and the examples"), picked: true },
	{ part: 'logs', label: localize('nextActionPrediction.export.logs', "Logs"), detail: localize('nextActionPrediction.export.logs.detail', "NAP's logs from every runtime process"), picked: true },
	{ part: 'cliLogs', label: localize('nextActionPrediction.export.cliLogs', "Raw Copilot CLI logs"), detail: localize('nextActionPrediction.export.cliLogs.detail', "The full events.jsonl of each session (large)"), picked: false },
];

registerAction2(class ExportNextActionPredictionLogsAction extends Action2 {
	constructor() {
		super({
			id: 'chat.nextActionPrediction.exportLogs',
			title: localize2('nextActionPrediction.exportLogs', "Export Logs to Share"),
			category,
			f1: true,
			precondition: whenServed,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const quickInputService = accessor.get(IQuickInputService);
		const progressService = accessor.get(IProgressService);
		const notificationService = accessor.get(INotificationService);
		const commandService = accessor.get(ICommandService);
		const clipboardService = accessor.get(IClipboardService);
		const services = commandServices(accessor);
		const ranges: (IQuickPickItem & { readonly days: number })[] = [
			{ label: localize('nextActionPrediction.export.week', "Last 7 days"), days: 7 },
			{ label: localize('nextActionPrediction.export.day', "Last 24 hours"), days: 1 },
			{ label: localize('nextActionPrediction.export.threeDays', "Last 3 days"), days: 3 },
			{ label: localize('nextActionPrediction.export.month', "Last 30 days"), days: 30 },
			{ label: localize('nextActionPrediction.export.everything', "Everything NAP kept"), days: 0 },
		];
		const range = await quickInputService.pick(ranges, { title: localize('nextActionPrediction.export.rangeTitle', "NAP: Export Logs to Share (1/2)"), placeHolder: localize('nextActionPrediction.export.rangePlaceholder', "How far back?") });
		if (!range) {
			return;
		}
		const chosen = await quickInputService.pick(exportParts.map(p => ({ ...p })), { title: localize('nextActionPrediction.export.partsTitle', "NAP: Export Logs to Share (2/2)"), placeHolder: localize('nextActionPrediction.export.partsPlaceholder', "What to include"), canPickMany: true });
		if (!chosen?.length) {
			return;
		}
		let ran: Awaited<ReturnType<typeof runNextActionPredictionCommand<'exportLogs'>>>;
		try {
			ran = await progressService.withProgress({ location: ProgressLocation.Notification, title: localize('nextActionPrediction.export.progress', "NAP: exporting logs...") },
				() => runNextActionPredictionCommand(services, 'exportLogs', { days: range.days, parts: chosen.map(c => c.part) }));
		} catch (error) {
			notificationService.error(localize('nextActionPrediction.export.failed', "NAP: the export failed: {0}", String(error).slice(0, 200)));
			return;
		}
		if (!ran) {
			return;
		}
		const { result, binding } = ran;
		const file = binding.connection.resourceUris.fromAgentHost(URI.file(result.path));
		const reveal = localize('nextActionPrediction.export.reveal', "Reveal in File Explorer");
		const copy = localize('nextActionPrediction.export.copy', "Copy Path");
		notificationService.prompt(Severity.Info, localize('nextActionPrediction.export.done', "NAP: exported {0} decisions from {1} sessions ({2} MB) to {3}. Keys and tokens are masked, but it holds your prompts and transcripts, so share it only with the NAP team.", result.decisions, result.sessions, (result.bytes / 1_048_576).toFixed(1), result.path), [
			...(file.scheme === Schemas.file ? [{ label: reveal, run: () => commandService.executeCommand('revealFileInOS', file) }] : []),
			{ label: copy, run: () => clipboardService.writeText(result.path) },
		]);
	}
});

registerAction2(class ShowNextActionPredictionTelemetryReportAction extends Action2 {
	constructor() {
		super({
			id: 'chat.nextActionPrediction.showTelemetryReport',
			title: localize2('nextActionPrediction.showTelemetryReport', "Show Local Telemetry Report"),
			category,
			f1: true,
			precondition: whenServed,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const editorService = accessor.get(IEditorService);
		const ran = await runNextActionPredictionCommand(commandServices(accessor), 'getTelemetryReport');
		if (ran) {
			await editorService.openEditor({ resource: undefined, contents: JSON.stringify(ran.result.reports, null, 2), languageId: 'json', options: { pinned: true } });
		}
	}
});

registerAction2(class ConnectNextActionPredictionGitHubAction extends Action2 {
	constructor() {
		super({
			id: 'chat.nextActionPrediction.connectGitHub',
			title: localize2('nextActionPrediction.connectGitHub', "Connect GitHub"),
			category,
			f1: true,
			precondition: whenServed,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const notificationService = accessor.get(INotificationService);
		const defaultAccountService = accessor.get(IDefaultAccountService);
		const ran = await runNextActionPredictionCommand(commandServices(accessor), 'connectGitHub');
		if (!ran) {
			return;
		}
		const connected = (account: string | undefined) => notificationService.info(localize('nextActionPrediction.connectGitHub.connected', "NAP reads GitHub as {0}, the account VS Code is signed in with. Manage it in the Accounts menu.", account ?? localize('nextActionPrediction.connectGitHub.you', "you")));
		const failed = () => notificationService.warn(localize('nextActionPrediction.connectGitHub.failed', "NAP could not connect to GitHub. Sign in with GitHub from the Accounts menu, then try again."));
		if (ran.result.connected) {
			connected(ran.result.account);
			return;
		}
		// The session has no GitHub sign-in NAP reads with: offer one, which the session takes up as any session does.
		const nap = ran.binding.connection.nextActionPrediction!;
		const chat = URI.parse(ran.binding.chat);
		notificationService.prompt(Severity.Warning, localize('nextActionPrediction.connectGitHub.signIn', "NAP can't read GitHub for this session: it has no GitHub sign-in. Sign in with GitHub?"), [{
			label: localize('nextActionPrediction.connectGitHub.signInAction', "Sign In with GitHub"),
			run: async () => {
				if (!await defaultAccountService.signIn()) {
					return failed();
				}
				const again = await nap.command(chat, { command: 'connectGitHub' }).catch(() => undefined);
				return again?.connected ? connected(again.account) : failed();
			},
		}]);
	}
});
