/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../../base/common/async.js';
import { Emitter } from '../../../../../../base/common/event.js';
import { constObservable } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { INotificationHandle, IPromptChoice, IPromptOptions, NotificationMessage, Severity } from '../../../../../../platform/notification/common/notification.js';
import { TestNotificationService } from '../../../../../../platform/notification/test/common/testNotificationService.js';
import { IExtensionsWorkbenchService } from '../../../../extensions/common/extensions.js';
import { AgentPluginRecommendations } from '../../../browser/claudePluginRecommendations.js';
import { IChatRequestSubmittedEvent, IChatService } from '../../../common/chatService/chatService.js';
import { parseMarketplaceReference } from '../../../common/plugins/marketplaceReference.js';
import { IMarketplacePlugin, IPluginMarketplaceService, MarketplaceType, PluginSourceKind } from '../../../common/plugins/pluginMarketplaceService.js';

suite('AgentPluginRecommendations', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('counts the uninstalled marketplace plugins the workspace recommends, by their marketplace\'s label or manifest name', async () => {
		const marketplaceReference = parseMarketplaceReference('owner/marketplace')!;
		const createPlugin = (name: string): IMarketplacePlugin => ({
			name,
			description: '',
			version: '1.0.0',
			source: name,
			sourceDescriptor: { kind: PluginSourceKind.RelativePath, path: name },
			marketplace: marketplaceReference.displayLabel,
			marketplaceName: 'team-plugins',
			marketplaceReference,
			marketplaceType: MarketplaceType.Copilot,
		});
		const submitted = store.add(new Emitter<IChatRequestSubmittedEvent>());
		const messages: NotificationMessage[] = [];
		store.add(new AgentPluginRecommendations(
			new class extends mock<IChatService>() {
				override readonly onDidSubmitRequest = submitted.event;
			}(),
			new class extends mock<IPluginMarketplaceService>() {
				override readonly recommendedPlugins = constObservable(new Set([
					`by-label@${marketplaceReference.displayLabel}`,
					'by-manifest-name@team-plugins',
					'installed@team-plugins',
					'unknown@team-plugins',
				]));
				override readonly installedPlugins = constObservable([{ pluginUri: URI.file('/plugins/installed'), plugin: createPlugin('installed') }]);
				override readonly lastFetchedPlugins = constObservable(['by-label', 'by-manifest-name', 'installed', 'not-recommended'].map(createPlugin));
			}(),
			new class extends TestNotificationService {
				override prompt(severity: Severity, message: NotificationMessage, choices: IPromptChoice[], options?: IPromptOptions): INotificationHandle {
					messages.push(message);
					return super.prompt(severity, message, choices, options);
				}
			}(),
			new class extends mock<IExtensionsWorkbenchService>() { }(),
		));

		submitted.fire({ chatSessionResource: URI.parse('chat-session:/one') });
		await timeout(0);

		assert.deepStrictEqual(messages, ['This workspace recommends 2 agent plugins.']);
	});
});
