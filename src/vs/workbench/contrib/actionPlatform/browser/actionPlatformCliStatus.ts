/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../nls.js';
import { cliFeaturesEnabled, ICliResolution } from '../../../../platform/actionPlatformRequest/common/actionPlatformCliVersion.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IStatusbarEntry, IStatusbarEntryAccessor, IStatusbarService, StatusbarAlignment } from '../../../services/statusbar/browser/statusbar.js';
import { IActionPlatformService } from './actionPlatformService.js';

const INSTALL_CLI_COMMAND = 'actionPlatform.installPinnedCli';
const SHOW_CLI_COMMAND = 'actionPlatform.showCliStatus';
const category = localize2('actionPlatform.category', "Action Platform");

function sourceLabel(resolution: ICliResolution): string {
	switch (resolution.source) {
		case 'pinned':
			return localize('actionPlatform.cli.source.pinned', "pinned private install");
		case 'path':
			return localize('actionPlatform.cli.source.path', "PATH");
		default:
			return localize('actionPlatform.cli.source.none', "not installed");
	}
}

function reasonText(resolution: ICliResolution): string | undefined {
	switch (resolution.reason) {
		case 'outOfRange':
			return localize('actionPlatform.cli.reason.outOfRange', "The action-platform CLI {0} on PATH is outside the tested range. Agent MCP and local release and deploy are disabled.", resolution.version ?? '?');
		case 'unknownVersion':
			return localize('actionPlatform.cli.reason.unknownVersion', "The action-platform CLI on PATH did not report a version. Agent MCP and local release and deploy are disabled.");
		case 'missing':
			return localize('actionPlatform.cli.reason.missing', "The action-platform CLI is not installed. Install it with \"pipx install action-platform\" or run \"Install Pinned Action Platform CLI\".");
		default:
			return undefined;
	}
}

function installText(resolution: ICliResolution): string | undefined {
	switch (resolution.install) {
		case 'installing':
			return localize('actionPlatform.cli.install.running', "Installing the pinned CLI in the background.");
		case 'failed':
			return localize('actionPlatform.cli.install.failed', "Pinned install failed: {0}", resolution.installError ?? '');
		case 'unavailable':
			return localize('actionPlatform.cli.install.unavailable', "Pinned install needs python3 or uv.");
		default:
			return undefined;
	}
}

function describeCliResolution(resolution: ICliResolution): string {
	const summary = localize('actionPlatform.cli.summary', "Action Platform CLI: {0}. Pinned {1}, PATH {2}.", sourceLabel(resolution), resolution.pinnedVersion ?? '-', resolution.pathVersion ?? '-');
	const parts = [summary, reasonText(resolution), installText(resolution)];

	return parts.filter(Boolean).join(' ');
}

class ActionPlatformCliStatusContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.actionPlatformCliStatus';

	private readonly entry = this._register(new MutableDisposable<IStatusbarEntryAccessor>());
	private warned = false;

	constructor(
		@IActionPlatformService private readonly platform: IActionPlatformService,
		@IStatusbarService private readonly statusbarService: IStatusbarService,
		@INotificationService private readonly notificationService: INotificationService,
	) {
		super();

		if (!platform.supportsGit) {
			return;
		}

		this._register(platform.onDidChangeCliResolution(resolution => this.update(resolution)));
		platform.cliResolution().then(resolution => this.update(resolution), () => undefined);
	}

	private update(resolution: ICliResolution): void {
		const props: IStatusbarEntry = {
			name: localize('actionPlatform.cli.statusName', "Action Platform CLI"),
			text: cliFeaturesEnabled(resolution) ? `$(terminal) ${resolution.version ?? ''}`.trim() : `$(warning) ${resolution.version ?? localize('actionPlatform.cli.statusMissing', "CLI")}`,
			ariaLabel: describeCliResolution(resolution),
			tooltip: describeCliResolution(resolution),
			command: SHOW_CLI_COMMAND,
		};

		if (this.entry.value) {
			this.entry.value.update(props);
		} else {
			this.entry.value = this.statusbarService.addEntry(props, 'actionPlatform.cli', StatusbarAlignment.RIGHT, 0);
		}

		if (resolution.degraded && resolution.install !== 'installing' && !this.warned) {
			this.warned = true;
			this.notificationService.prompt(Severity.Warning, describeCliResolution(resolution), [{
				label: localize('actionPlatform.cli.install', "Install Pinned CLI"),
				run: () => this.platform.installCli(),
			}]);
		}
	}
}

registerWorkbenchContribution2(ActionPlatformCliStatusContribution.ID, ActionPlatformCliStatusContribution, WorkbenchPhase.AfterRestored);

registerAction2(class extends Action2 {
	constructor() {
		super({ id: INSTALL_CLI_COMMAND, title: localize2('actionPlatform.installPinnedCli', "Install Pinned Action Platform CLI"), category, f1: true });
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const platform = accessor.get(IActionPlatformService);
		const notificationService = accessor.get(INotificationService);

		notificationService.info(localize('actionPlatform.cli.installing', "Installing the pinned Action Platform CLI..."));
		const resolution = await platform.installCli();

		notificationService.notify({ severity: resolution.source === 'pinned' ? Severity.Info : Severity.Warning, message: describeCliResolution(resolution) });
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: SHOW_CLI_COMMAND, title: localize2('actionPlatform.showCliStatus', "Show Action Platform CLI Status"), category, f1: true });
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const platform = accessor.get(IActionPlatformService);
		const notificationService = accessor.get(INotificationService);
		const resolution = await platform.cliResolution(true);

		notificationService.prompt(resolution.degraded ? Severity.Warning : Severity.Info, describeCliResolution(resolution), resolution.source === 'pinned' ? [] : [{
			label: localize('actionPlatform.cli.install', "Install Pinned CLI"),
			run: () => platform.installCli(),
		}]);
	}
});
