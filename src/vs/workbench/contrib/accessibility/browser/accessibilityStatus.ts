/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Disposable, MutableDisposable } from '../../../../base/common/lifecycle.js';
import Severity from '../../../../base/common/severity.js';
import { localize } from '../../../../nls.js';
import { IAccessibilityService } from '../../../../platform/accessibility/common/accessibility.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { INotificationHandle, INotificationService, IPromptChoice, NotificationPriority } from '../../../../platform/notification/common/notification.js';
import { IWorkbenchContribution } from '../../../common/contributions.js';
import { IStatusbarEntryAccessor, IStatusbarService, StatusbarAlignment } from '../../../services/statusbar/browser/statusbar.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';

export class AccessibilityStatus extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.accessibilityStatus';

	private screenReaderNotification: INotificationHandle | null = null;
	private readonly screenReaderNotificationCloseListener = this._register(new MutableDisposable());
	private promptedScreenReader: boolean = false;
	private readonly screenReaderModeElement = this._register(new MutableDisposable<IStatusbarEntryAccessor>());
	private readonly screenReaderPromptScheduler = this._register(new RunOnceScheduler(() => {
		if (this.shouldPromptScreenReader()) {
			this.showScreenReaderNotification();
		} else {
			this.promptedScreenReader = false;
		}
	}, 100));

	constructor(
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@INotificationService private readonly notificationService: INotificationService,
		@IAccessibilityService private readonly accessibilityService: IAccessibilityService,
		@IStatusbarService private readonly statusbarService: IStatusbarService,
		@IOpenerService private readonly openerService: IOpenerService,
	) {
		super();

		this._register(CommandsRegistry.registerCommand({
			id: 'showEditorScreenReaderNotification',
			handler: () => {
				if (this.screenReaderPromptScheduler.isScheduled() && this.shouldPromptScreenReader()) {
					this.screenReaderPromptScheduler.cancel();
				}
				this.showScreenReaderNotification();
			}
		}));

		this.updateScreenReaderModeElement(this.accessibilityService.isScreenReaderOptimized());

		this.registerListeners();
	}

	private registerListeners(): void {
		this._register(this.accessibilityService.onDidChangeScreenReaderOptimized(() => this.onScreenReaderModeChange()));

		this._register(this.configurationService.onDidChangeConfiguration(c => {
			if (c.affectsConfiguration('editor.accessibilitySupport')) {
				this.onScreenReaderModeChange();
			}
		}));
	}

	private showScreenReaderNotification(): void {
		if (this.screenReaderNotification?.visible) {
			return;
		}
		this.screenReaderNotification?.close();

		const enabled = this.configurationService.getValue('editor.accessibilitySupport') === 'on';
		const message = enabled
			? localize('screenReaderEnabledExplanation', "Screen reader optimized mode is enabled.")
			: localize('screenReaderDetectedExplanation.question', "Screen reader usage detected. Do you want to enable {0} to optimize the editor for screen reader usage?", 'editor.accessibilitySupport');
		const choices: IPromptChoice[] = enabled ? [{
			label: localize('screenReaderEnabledExplanation.turnOff', "Turn Off"),
			run: () => this.configurationService.updateValue('editor.accessibilitySupport', 'off', ConfigurationTarget.USER)
		}] : [{
			label: localize('screenReaderDetectedExplanation.answerYes', "Yes"),
			run: () => this.configurationService.updateValue('editor.accessibilitySupport', 'on', ConfigurationTarget.USER)
		}, {
			label: localize('screenReaderDetectedExplanation.answerNo', "No"),
			run: () => this.configurationService.updateValue('editor.accessibilitySupport', 'off', ConfigurationTarget.USER)
		}];
		choices.push({
			label: localize('screenReaderDetectedExplanation.answerLearnMore', "Learn More"),
			run: () => this.openerService.open('https://code.visualstudio.com/docs/editor/accessibility#_screen-readers')
		});

		this.screenReaderNotification = this.notificationService.prompt(
			Severity.Info,
			message,
			choices,
			{
				sticky: true,
				priority: NotificationPriority.URGENT
			}
		);

		this.screenReaderNotificationCloseListener.value = this.screenReaderNotification.onDidClose(() => {
			this.screenReaderNotification = null;
			this.screenReaderNotificationCloseListener.clear();
		});
	}

	private updateScreenReaderModeElement(visible: boolean): void {
		if (visible) {
			if (!this.screenReaderModeElement.value) {
				const text = localize('screenReaderDetected', "Screen Reader Optimized");
				this.screenReaderModeElement.value = this.statusbarService.addEntry({
					name: localize('status.editor.screenReaderMode', "Screen Reader Mode"),
					text,
					ariaLabel: text,
					command: 'showEditorScreenReaderNotification',
					kind: 'prominent',
					showInAllWindows: true
				}, 'status.editor.screenReaderMode', StatusbarAlignment.RIGHT, 100.6);
			}
		} else {
			this.screenReaderModeElement.clear();
		}
	}

	private shouldPromptScreenReader(): boolean {
		return this.accessibilityService.isScreenReaderOptimized() && this.configurationService.getValue('editor.accessibilitySupport') === 'auto';
	}

	private onScreenReaderModeChange(): void {
		if (!this.promptedScreenReader && this.shouldPromptScreenReader()) {
			this.promptedScreenReader = true;
			this.screenReaderPromptScheduler.schedule();
		}

		if (this.screenReaderNotification) {
			this.screenReaderNotification.close();
		}
		this.updateScreenReaderModeElement(this.accessibilityService.isScreenReaderOptimized());
	}
}
