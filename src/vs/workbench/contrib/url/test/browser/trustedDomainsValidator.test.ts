/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IBaseDialogOptions, IPrompt, IPromptResult, IPromptResultWithCancel, IPromptWithCustomCancel, IPromptWithDefaultCancel } from '../../../../../platform/dialogs/common/dialogs.js';
import { TestDialogService } from '../../../../../platform/dialogs/test/common/testDialogService.js';
import { NullOpenerService } from '../../../../../platform/opener/test/common/nullOpenerService.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { IWorkspaceTrustManagementService, IWorkspaceTrustRequestService } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { OpenerValidatorContributions } from '../../browser/trustedDomainsValidator.js';
import { MockTrustedDomainService } from './mockTrustedDomainService.js';

suite('OpenerValidatorContributions', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	function createValidator(isWorkspaceTrusted: boolean, trustRequestResult: boolean | undefined) {
		let trustRequestCount = 0;
		const prompts: Pick<IBaseDialogOptions, 'custom' | 'detail'>[] = [];
		const dialogService = new class extends TestDialogService {
			override prompt<T>(prompt: IPromptWithCustomCancel<T>): Promise<IPromptResultWithCancel<T>>;
			override prompt<T>(prompt: IPromptWithDefaultCancel<T>): Promise<IPromptResult<T>>;
			override prompt<T>(prompt: IPrompt<T>): Promise<IPromptResult<T>>;
			override async prompt<T>(prompt: IPrompt<T> | IPromptWithCustomCancel<T>): Promise<IPromptResult<T> | IPromptResultWithCancel<T>> {
				prompts.push({ custom: prompt.custom, detail: prompt.detail });
				return { result: false as T };
			}
		}();
		const productService = {
			nameShort: 'Code'
		} as IProductService;
		const workspaceTrustManagementService = {
			isWorkspaceTrusted: () => isWorkspaceTrusted
		} as IWorkspaceTrustManagementService;
		const workspaceTrustRequestService = {
			requestWorkspaceTrust: async () => {
				trustRequestCount++;
				return trustRequestResult;
			}
		} as IWorkspaceTrustRequestService;

		const validator = new OpenerValidatorContributions(
			NullOpenerService,
			undefined!,
			dialogService,
			productService,
			undefined!,
			undefined!,
			undefined!,
			undefined!,
			undefined!,
			undefined!,
			workspaceTrustManagementService,
			workspaceTrustRequestService,
			new MockTrustedDomainService(),
		);

		return { validator, prompts, getTrustRequestCount: () => trustRequestCount };
	}

	test('requires workspace trust for command URIs from the workspace', async () => {
		const trusted = createValidator(true, undefined);
		const accepted = createValidator(false, true);
		const cancelled = createValidator(false, undefined);
		const notFromWorkspace = createValidator(false, undefined);
		const commandsDisabled = createValidator(false, undefined);
		const commandNotAllowlisted = createValidator(false, undefined);

		assert.deepStrictEqual({
			trusted: await trusted.validator.validateLink('command:workbench.action.openSettings?%22security.workspace.trust.enabled%22', { fromWorkspace: true, allowCommands: true }),
			trustedRequestCount: trusted.getTrustRequestCount(),
			accepted: await accepted.validator.validateLink('command:workbench.action.openSettings?%22security.workspace.trust.enabled%22', { fromWorkspace: true, allowCommands: true }),
			acceptedRequestCount: accepted.getTrustRequestCount(),
			cancelled: await cancelled.validator.validateLink('command:workbench.action.openSettings?%22security.workspace.trust.enabled%22', { fromWorkspace: true, allowCommands: true }),
			cancelledRequestCount: cancelled.getTrustRequestCount(),
			notFromWorkspace: await notFromWorkspace.validator.validateLink('command:workbench.action.openSettings?%22security.workspace.trust.enabled%22'),
			notFromWorkspaceRequestCount: notFromWorkspace.getTrustRequestCount(),
			commandsDisabled: await commandsDisabled.validator.validateLink('command:workbench.action.openSettings?%22security.workspace.trust.enabled%22', { fromWorkspace: true, allowCommands: false }),
			commandsDisabledRequestCount: commandsDisabled.getTrustRequestCount(),
			commandNotAllowlisted: await commandNotAllowlisted.validator.validateLink('command:workbench.action.openSettings?%22security.workspace.trust.enabled%22', { fromWorkspace: true, allowCommands: ['workbench.action.closeWindow'] }),
			commandNotAllowlistedRequestCount: commandNotAllowlisted.getTrustRequestCount(),
		}, {
			trusted: true,
			trustedRequestCount: 0,
			accepted: true,
			acceptedRequestCount: 1,
			cancelled: false,
			cancelledRequestCount: 1,
			notFromWorkspace: true,
			notFromWorkspaceRequestCount: 0,
			commandsDisabled: true,
			commandsDisabledRequestCount: 0,
			commandNotAllowlisted: true,
			commandNotAllowlistedRequestCount: 0,
		});
	});

	test('uses custom dialog when link detail exceeds 1000 characters', async () => {
		const { validator, prompts } = createValidator(false, undefined);
		const prefix = 'https://example.com/';
		const atThreshold = prefix + 'a'.repeat(1000 - prefix.length);
		const overThreshold = prefix + 'a'.repeat(1001 - prefix.length);
		const uriWithLongQuery = URI.parse(`${prefix}oauth?scope=${'a'.repeat(1500)}`);
		const uriWithLongPath = URI.parse(`${prefix}${'a'.repeat(1001)}`);

		await validator.validateLink(atThreshold);
		await validator.validateLink(overThreshold);
		await validator.validateLink(uriWithLongQuery);
		await validator.validateLink(uriWithLongPath);

		assert.deepStrictEqual(prompts, [
			{ custom: false, detail: atThreshold },
			{ custom: true, detail: overThreshold },
			{ custom: false, detail: `${prefix}oauth?...${'a'.repeat(34)}` },
			{ custom: true, detail: uriWithLongPath.toString(true) },
		]);
	});
});
