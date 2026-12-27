/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../base/browser/dom.js';
import { Radio } from '../../../../base/browser/ui/radio/radio.js';
import { ComponentFixtureContext, defineComponentFixture, defineThemedFixtureGroup } from './fixtureUtils.js';

export default defineThemedFixtureGroup({ path: 'platform/' }, {
	MultiLine: defineComponentFixture({
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['A three-option segmented radio group shows Off, GitHub Environment, and Dev Tunnel. GitHub Environment is selected, with a raised surface, neutral border, and bold title. Each option has a brief description below its label. There is no bar beneath the selection.'],
		render: renderMultiLineRadio,
	}),
});

function renderMultiLineRadio({ container, disposableStore }: ComponentFixtureContext): void {
	container.style.width = '680px';
	container.style.padding = '12px';
	container.style.backgroundColor = 'var(--vscode-editor-background)';
	container.style.color = 'var(--vscode-foreground)';
	container.style.fontFamily = 'var(--vscode-font-family, sans-serif)';

	const radio = disposableStore.add(new Radio({
		ariaLabel: 'Sharing method',
		className: 'segmented',
		items: [
			{ text: '$(circle-slash) Off', ariaLabel: 'Off: Not shared with other devices' },
			{ text: '$(github) GitHub Environment', ariaLabel: 'GitHub Environment', isActive: true },
			{ text: '$(globe) Dev Tunnel', ariaLabel: 'Dev Tunnel' },
		],
	}));
	radio.domNode.classList.add('multi-line');
	container.appendChild(radio.domNode);

	for (const [index, description] of [
		'Not shared with other devices',
		'VS Code, browser, and Copilot apps',
		'VS Code and browser',
	].entries()) {
		const detail = dom.append(radio.optionElements[index], dom.$('span.radio-fixture-description', undefined, description));
		detail.style.flexBasis = '100%';
		detail.style.minWidth = '0';
		detail.style.fontWeight = 'var(--vscode-fontWeight-regular)';
		detail.style.color = 'var(--vscode-descriptionForeground)';
	}
}
