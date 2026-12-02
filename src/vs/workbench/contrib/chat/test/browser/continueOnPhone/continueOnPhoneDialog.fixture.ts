/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../../../base/common/uri.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ILayoutService } from '../../../../../../platform/layout/browser/layoutService.js';
import { IHostService } from '../../../../../services/host/browser/host.js';
import { ComponentFixtureContext, createEditorServices, defineComponentFixture, defineThemedFixtureGroup, waitForFixtureDomCondition } from '../../../../../test/browser/componentFixtures/fixtureUtils.js';
import { ContinueOnPhoneDialog, IContinueOnPhoneOptions } from '../../../browser/continueOnPhone/continueOnPhoneDialog.js';

const taskUrl = URI.parse('https://github.com/copilot/tasks/9f3c2b1a-5d4e-4c3b-8a7f-1e2d3c4b5a69?source=vscode');

export default defineThemedFixtureGroup({ path: 'chat/continueOnPhone/' }, {
	CloudSession: defineComponentFixture({ render: ctx => renderDialog(ctx, { url: taskUrl, title: 'Fix flaky terminal tests' }) }),
	WithoutTitle: defineComponentFixture({ render: ctx => renderDialog(ctx, { url: taskUrl }) }),
});

async function renderDialog(ctx: ComponentFixtureContext, options: IContinueOnPhoneOptions): Promise<void> {
	ctx.container.style.width = '560px';
	ctx.container.style.height = '600px';
	ctx.container.style.position = 'relative';
	// The dialog's modal block is fixed: it covers, and centers the dialog in, the fixture rather than the page
	ctx.container.style.transform = 'translateZ(0)';

	const instantiationService = createEditorServices(ctx.disposableStore, {
		colorTheme: ctx.theme,
		additionalServices: reg => {
			reg.defineInstance(ILayoutService, new class extends mock<ILayoutService>() { override readonly activeContainer = ctx.container; }());
			reg.defineInstance(IHostService, new class extends mock<IHostService>() { override async setWindowDimmed() { } }());
		},
	});
	const dialog = ctx.disposableStore.add(instantiationService.createInstance(ContinueOnPhoneDialog, options));
	void dialog.show();
	await waitForFixtureDomCondition(ctx.container, () => !!ctx.container.querySelector('.continue-on-phone-qr svg'), ctx.disposableStore);
}
