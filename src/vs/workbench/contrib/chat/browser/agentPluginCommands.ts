/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Promises, raceTimeout } from '../../../../base/common/async.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { getErrorMessage } from '../../../../base/common/errors.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr, IContextKey, IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { NotificationTelemetryId } from '../../../../platform/notification/common/notificationTelemetry.js';
import { IProgressService, ProgressLocation } from '../../../../platform/progress/common/progress.js';
import { IWorkbenchContribution } from '../../../common/contributions.js';
import { ChatContextKeys } from '../common/actions/chatContextKeys.js';
import { SessionType } from '../common/chatSessionsService.js';
import { ICustomizationHarnessService, ICustomizationPluginUpdateResult } from '../common/customizationHarnessService.js';
import { IPluginInstallService } from '../common/plugins/pluginInstallService.js';
import { IPluginUpdatesService } from './aiCustomization/pluginUpdatesService.js';
import { ForceUpdateAgentPluginsCommandId, InstalledAgentPluginsViewId, UpdateAgentPluginsCommandId, UpdatingAgentPluginsContext } from './chat.js';

let updatingPluginsContextKey: IContextKey<boolean> | undefined;
let updatePluginsPromise: Promise<void> | undefined;
let copilotUpdatePending = false;
const copilotUpdateForegroundWaitMs = 30_000;

function getPluginLabel(plugin: ICustomizationPluginUpdateResult): string {
	return plugin.marketplace ? `${plugin.name}@${plugin.marketplace}` : plugin.name;
}

function notifyCopilotUpdateFailure(notificationService: INotificationService, details: string): void {
	notificationService.error(localize('agentPlugins.copilotUpdatesFailed', "Failed to update Copilot plugins: {0}", details));
}

function reportCopilotPluginUpdates(results: readonly ICustomizationPluginUpdateResult[], notificationService: INotificationService): boolean {
	const failed = results.filter(result => !result.success);
	const warnings = results.flatMap(result => result.warnings?.map(warning => localize('agentPlugins.copilotPluginWarning', "{0}: {1}", getPluginLabel(result), warning)) ?? []);
	const updated = results.filter(result => result.success && result.changed === true);
	const unknown = results.some(result => result.success && result.changed === undefined);
	if (failed.length > 0) {
		const details = failed.map(result => result.error ? localize('agentPlugins.copilotPluginError', "{0}: {1}", getPluginLabel(result), result.error) : getPluginLabel(result));
		notifyCopilotUpdateFailure(notificationService, details.join('; '));
	}
	if (warnings.length > 0) {
		notificationService.warn(localize('agentPlugins.copilotUpdateWarnings', "Copilot plugin update warnings: {0}", warnings.join('; ')));
	}
	if (updated.length > 0) {
		notificationService.info(localize('agentPlugins.copilotPluginsUpdated', "Updated Copilot plugins: {0}", updated.map(getPluginLabel).join(', ')));
	} else if (unknown && failed.length === 0 && warnings.length === 0) {
		notificationService.info(localize('agentPlugins.copilotUpdateComplete', "Copilot plugin update complete."));
	}
	return !unknown && updated.length === 0 && failed.length === 0 && warnings.length === 0;
}

function notifyCopilotUpdateInBackground(notificationService: INotificationService): void {
	notificationService.info(localize('agentPlugins.copilotUpdateInBackground', "Copilot is still updating plugins in the background. Velocity will report the result when it finishes."));
}

/**
 * Uses the same manual flow as the Plugins page: refresh catalogs, check, and apply only confirmed
 * updates for locally owned marketplaces with auto-update off. The runtime owns auto-updating ones.
 */
async function updateCopilotPlugins(pluginUpdatesService: IPluginUpdatesService, progressService: IProgressService, notificationService: INotificationService): Promise<boolean> {
	let inBackground = false;
	copilotUpdatePending = true;
	const update = (async () => {
		try {
			const upToDate = reportCopilotPluginUpdates(await pluginUpdatesService.checkAndApply(), notificationService);
			if (upToDate && inBackground) {
				notificationService.info(localize('agentPlugins.copilotPluginsUpToDate', "Copilot plugins are up to date."));
			}
			return upToDate;
		} catch (error) {
			notifyCopilotUpdateFailure(notificationService, getErrorMessage(error));
			return false;
		} finally {
			copilotUpdatePending = false;
		}
	})();

	return (await progressService.withProgress({
		location: ProgressLocation.Notification,
		telemetry: NotificationTelemetryId.PluginUpdate,
		title: localize('agentPlugins.updatingCopilotPlugins', "Updating Copilot plugins..."),
	}, () => raceTimeout(update, copilotUpdateForegroundWaitMs, () => {
		inBackground = true;
		notifyCopilotUpdateInBackground(notificationService);
	}))) ?? false;
}

function updatePlugins(accessor: ServicesAccessor, force: boolean): Promise<void> {
	if (updatePluginsPromise) {
		return updatePluginsPromise;
	}

	const notificationService = accessor.get(INotificationService);
	if (copilotUpdatePending) {
		notifyCopilotUpdateInBackground(notificationService);
		return Promise.resolve();
	}
	const pluginInstallService = accessor.get(IPluginInstallService);
	const progressService = accessor.get(IProgressService);
	const pluginUpdatesService = accessor.get(IPluginUpdatesService);
	const copilotProvider = accessor.get(ICustomizationHarnessService).findHarnessById(SessionType.AgentHostCopilot)?.pluginUpdateProvider;
	let copilotUpdate: Promise<boolean>;
	if (!copilotProvider) {
		copilotUpdate = Promise.resolve(true);
	} else if (pluginUpdatesService.state.get().provider !== copilotProvider) {
		// Checking for SDK plugin updates needs a live Copilot chat to query the runtime.
		notificationService.info(localize('agentPlugins.copilotChatRequired', "Select a Copilot CLI chat to check for Copilot plugin updates."));
		copilotUpdate = Promise.resolve(false);
	} else {
		copilotUpdate = updateCopilotPlugins(pluginUpdatesService, progressService, notificationService);
	}

	updatingPluginsContextKey?.set(true);
	updatePluginsPromise = (async () => {
		try {
			const [vscodeUpToDate, copilotUpToDate] = await Promises.settled([
				pluginInstallService.updateAllPlugins({ force }, CancellationToken.None).then(result => result.updatedNames.length === 0 && result.failedNames.length === 0),
				copilotUpdate,
			]);
			if (vscodeUpToDate && copilotUpToDate) {
				notificationService.info(localize('agentPlugins.upToDate', "Plugins are up to date."));
			}
		} catch (error) {
			notificationService.error(localize('agentPlugins.updateFailed', "Failed to update plugins: {0}", getErrorMessage(error)));
			throw error;
		} finally {
			updatePluginsPromise = undefined;
			updatingPluginsContextKey?.set(false);
		}
	})();

	return updatePluginsPromise;
}

class CheckForPluginUpdatesCommand extends Action2 {
	constructor() {
		super({
			id: UpdateAgentPluginsCommandId,
			title: localize2('agentPlugins.checkForUpdates', "Update Plugins"),
			category: localize2('chat.category', "Chat"),
			icon: Codicon.refresh,
			precondition: ContextKeyExpr.and(ChatContextKeys.enabled, UpdatingAgentPluginsContext.negate()),
			f1: true,
			menu: [{
				id: MenuId.ViewTitle,
				when: ContextKeyExpr.and(
					ContextKeyExpr.equals('view', InstalledAgentPluginsViewId),
					ChatContextKeys.Setup.hidden.negate(),
					ChatContextKeys.Setup.disabledInWorkspace.negate(),
				),
				group: 'navigation',
				order: 1,
				alt: {
					id: ForceUpdateAgentPluginsCommandId,
					title: localize2('agentPlugins.forceUpdate', "Update Plugins (Force)"),
					icon: Codicon.refresh,
				},
			}],
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		await updatePlugins(accessor, false);
	}
}

class ForceUpdatePluginsCommand extends Action2 {
	constructor() {
		super({
			id: ForceUpdateAgentPluginsCommandId,
			title: localize2('agentPlugins.forceUpdate', "Update Plugins (Force)"),
			category: localize2('chat.category', "Chat"),
			icon: Codicon.refresh,
			precondition: ContextKeyExpr.and(ChatContextKeys.enabled, UpdatingAgentPluginsContext.negate()),
			f1: true,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		await updatePlugins(accessor, true);
	}
}

export class AgentPluginCommandsContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.chat.agentPluginCommands';

	constructor(
		@IContextKeyService contextKeyService: IContextKeyService,
	) {
		super();
		updatingPluginsContextKey = UpdatingAgentPluginsContext.bindTo(contextKeyService);

		this._register(registerAction2(CheckForPluginUpdatesCommand));
		this._register(registerAction2(ForceUpdatePluginsCommand));
	}
}
