/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isWeb, OperatingSystem, OS } from '../../../../../base/common/platform.js';
import { localize } from '../../../../../nls.js';
import { ConfigurationTarget, IConfigurationService, isConfigured } from '../../../../../platform/configuration/common/configuration.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { COPILOT_SANDBOX_ENABLED_KEY, IManagedSettingsService } from '../../../../../platform/policy/common/copilotManagedSettings.js';
import { AgentSandboxEnabledValue, AgentSandboxSettingId } from '../../../../../platform/sandbox/common/settings.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IAccountPolicyGateService, whenAccountPolicySettled } from '../../../../services/policies/common/accountPolicyService.js';
import { IRemoteAgentService } from '../../../../services/remote/common/remoteAgentService.js';

/** Resolves the retired extension's sandbox opt-in before submitting work to the replacement host. */
export class LegacyCopilotSandboxMigration {
	private static readonly decisionKey = 'chat.copilotCliSandboxMigration.decided';
	private pending: Promise<boolean> | undefined;

	constructor(
		@IConfigurationService private readonly configuration: IConfigurationService,
		@IManagedSettingsService private readonly managedSettings: IManagedSettingsService,
		@IAccountPolicyGateService private readonly policyGate: IAccountPolicyGateService,
		@IDialogService private readonly dialogs: IDialogService,
		@IRemoteAgentService private readonly remoteAgent: IRemoteAgentService,
		@IStorageService private readonly storage: IStorageService,
	) { }

	checkBeforeSend(): Promise<boolean> | undefined {
		if (this.pending) {
			return this.pending;
		}
		if (!this.needsDecision()) {
			return undefined;
		}
		return this.pending = this.prompt().finally(() => this.pending = undefined);
	}

	private needsDecision(): boolean {
		if (this.storage.getBoolean(LegacyCopilotSandboxMigration.decisionKey, StorageScope.PROFILE, false)) {
			return false;
		}
		const legacy = this.configuration.inspect<string>('github.copilot.chat.cli.sandbox.enabled');
		if (!isConfigured(legacy) || (legacy.value !== 'on' && legacy.value !== 'allowNetwork')) {
			return false;
		}
		const current = this.configuration.inspect(AgentSandboxSettingId.AgentSandboxEnabled);
		return !isConfigured(current) && current.memoryValue === undefined && current.policyValue === undefined
			&& this.managedSettings.getManagedSettingValue(COPILOT_SANDBOX_ENABLED_KEY) !== true;
	}

	private async prompt(): Promise<boolean> {
		const remote = !!this.remoteAgent.getConnection();
		const os = remote ? (await this.remoteAgent.getRawEnvironment())?.os : isWeb ? undefined : OS;
		if (remote && os === undefined) {
			throw new Error(localize('legacySandbox.hostUnavailable', "Could not check the Copilot host's operating system. Reconnect before sending a message."));
		}
		if (os !== OperatingSystem.Macintosh && os !== OperatingSystem.Linux) {
			return true;
		}
		await whenAccountPolicySettled(this.policyGate);
		if (!this.needsDecision()) {
			return true;
		}
		const { result } = await this.dialogs.prompt<AgentSandboxEnabledValue>({
			type: 'question',
			message: localize('legacySandbox.title', "Keep sandboxing enabled?"),
			detail: localize('legacySandbox.detail', "You enabled sandboxing for Copilot CLI. Copilot Agent Host now shares its sandbox setting with regular Copilot Chat. Your choice applies to both. Enabling sandboxing keeps your current network settings; outbound network access is allowed by default."),
			buttons: [
				{ label: localize('legacySandbox.enable', "Enable Sandboxing"), run: () => AgentSandboxEnabledValue.On },
				{ label: localize('legacySandbox.disable', "Leave Sandboxing Off"), run: () => AgentSandboxEnabledValue.Off },
			],
			cancelButton: true,
		});
		if (result === undefined) {
			return false;
		}
		// Settings or policy may have changed in another window while the dialog was open.
		await whenAccountPolicySettled(this.policyGate);
		if (this.needsDecision()) {
			await this.configuration.updateValue(AgentSandboxSettingId.AgentSandboxEnabled, result, ConfigurationTarget.USER_LOCAL);
			this.storage.store(LegacyCopilotSandboxMigration.decisionKey, true, StorageScope.PROFILE, StorageTarget.MACHINE);
		}
		return true;
	}
}
