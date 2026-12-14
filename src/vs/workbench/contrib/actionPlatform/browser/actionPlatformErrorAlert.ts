/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, EventType } from '../../../../base/browser/dom.js';
import { renderIcon } from '../../../../base/browser/ui/iconLabel/iconLabels.js';
import { disposableTimeout } from '../../../../base/common/async.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { classifyError, ErrorCode, IErrorClassification, redactSecrets } from '../common/actionPlatformMissionControl.js';

const COLLAPSED_LINES = 4;

export interface IErrorAlertOptions {
	readonly message: string;
	readonly kind?: string;
	readonly title?: string;
}

function errorTitle(classification: IErrorClassification, kind: string | undefined): string {
	switch (classification.code) {
		case 'branchNotFound': return localize('actionPlatform.error.branchNotFound', "Branch not found");
		case 'repositoryNotFound': return localize('actionPlatform.error.repositoryNotFound', "Repository not found");
		case 'appNotCloned': return localize('actionPlatform.error.appNotCloned', "App not found in the workspace");
		case 'authentication': return localize('actionPlatform.error.authentication', "Authentication failed");
		case 'permission': return localize('actionPlatform.error.permission', "Permission denied");
		case 'testsFailed': return localize('actionPlatform.error.testsFailed', "Tests failed");
		case 'mergeConflict': return localize('actionPlatform.error.mergeConflict', "Merge conflict");
		case 'stopped': return localize('actionPlatform.error.stopped', "Stopped");
	}

	switch (kind) {
		case 'git': return localize('actionPlatform.error.git', "Git error");
		case 'agent': return localize('actionPlatform.error.agent', "Agent error");
		case 'ci': return localize('actionPlatform.error.ci', "CI failed");
		case 'platform': return localize('actionPlatform.error.platform', "Platform error");
		case 'policy': return localize('actionPlatform.error.policy', "Blocked by policy");
		default: return localize('actionPlatform.error.generic', "Error");
	}
}

function errorGuidance(code: ErrorCode, ref: string | undefined): string | undefined {
	switch (code) {
		case 'branchNotFound': return localize('actionPlatform.error.branchNotFoundHint', "The remote branch \"{0}\" was not found. Check the configured base branch before retrying.", ref ?? '');
		case 'repositoryNotFound': return localize('actionPlatform.error.repositoryNotFoundHint', "The remote repository was not found or is not reachable with the current credentials.");
		case 'appNotCloned': return localize('actionPlatform.error.appNotClonedHint', "Clone the app into the workspace before retrying.");
		case 'authentication': return localize('actionPlatform.error.authenticationHint', "Sign in again or check the credentials of the code host before retrying.");
		case 'permission': return localize('actionPlatform.error.permissionHint', "The token lacks the permission this step needs.");
		case 'testsFailed': return localize('actionPlatform.error.testsFailedHint', "Check the failing tests in the Tests tab before retrying.");
		case 'mergeConflict': return localize('actionPlatform.error.mergeConflictHint', "Resolve the conflict in the worktree before retrying.");
		default: return undefined;
	}
}

/**
 * Renders an error alert: a classified title, an optional guidance line and the original message, with copy and expand.
 */
export function renderErrorAlert(container: HTMLElement, options: IErrorAlertOptions, clipboard: IClipboardService, store: DisposableStore): HTMLElement {
	const message = redactSecrets(options.message.trim());
	const classification = classifyError(message, options.kind);
	const guidance = errorGuidance(classification.code, classification.ref);
	const alert = append(container, $('.ap-td-alert'));
	const icon = append(alert, $('.ap-td-alert-icon'));
	const body = append(alert, $('.ap-td-alert-body'));

	alert.setAttribute('role', 'alert');
	icon.appendChild(renderIcon(Codicon.error));
	append(body, $('.ap-td-alert-title')).textContent = options.title ?? errorTitle(classification, options.kind);

	if (guidance) {
		append(body, $('.ap-td-alert-hint')).textContent = guidance;
	}

	const pre = append(body, $('pre.ap-td-alert-message'));
	const long = message.split('\n').length > COLLAPSED_LINES || message.length > 400;

	pre.textContent = message;

	if (long) {
		pre.classList.add('collapsed');

		const toggle = append(body, $('button.ap-td-link-button')) as HTMLButtonElement;

		toggle.textContent = localize('actionPlatform.error.showMore', "Show Full Message");
		toggle.setAttribute('aria-expanded', 'false');
		store.add(addDisposableListener(toggle, EventType.CLICK, e => {
			e.stopPropagation();

			const collapsed = pre.classList.toggle('collapsed');

			toggle.textContent = collapsed ? localize('actionPlatform.error.showMore', "Show Full Message") : localize('actionPlatform.error.showLess', "Show Less");
			toggle.setAttribute('aria-expanded', String(!collapsed));
		}));
	}

	const copy = append(alert, $('button.ap-td-icon-button.ap-td-alert-copy')) as HTMLButtonElement;
	const label = localize('actionPlatform.error.copy', "Copy Error Message");
	const timer = store.add(new DisposableStore());

	copy.setAttribute('aria-label', label);
	copy.title = label;
	copy.appendChild(renderIcon(Codicon.copy));
	store.add(addDisposableListener(copy, EventType.CLICK, async e => {
		e.stopPropagation();
		await clipboard.writeText(message);
		copy.replaceChildren(renderIcon(Codicon.check));
		copy.title = localize('actionPlatform.error.copied', "Copied");
		timer.clear();
		timer.add(disposableTimeout(() => {
			copy.replaceChildren(renderIcon(Codicon.copy));
			copy.title = label;
		}, 1500));
	}));

	return alert;
}
