/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../../../base/browser/window.js';
import { toDisposable } from '../../../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../base/test/common/utils.js';
import { ChatRichLink } from '../../../../browser/widget/chatContentParts/chatRichLink.js';
import '../../../../../../browser/media/style.css';
import '../../../../browser/widget/media/chat.css';
import '../../../../browser/widget/chatContentParts/media/chatInlineAnchorWidget.css';

suite('ChatRichLink', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('distinguishes working session colors from attention and pending checks', () => {
		const container = mainWindow.document.createElement('div');
		mainWindow.document.body.appendChild(container);
		store.add(toDisposable(() => container.remove()));
		container.style.setProperty('--vscode-textLink-foreground', '#123456');
		container.style.setProperty('--vscode-editorWarning-foreground', '#abcdef');
		const anchor = mainWindow.document.createElement('a');
		container.appendChild(anchor);
		const link = store.add(ChatRichLink.mount(anchor, mainWindow.document.createElement('span')));
		const states = (['session', 'chat'] as const).map(kind => {
			const colors = (['pending', 'warning', 'pending'] as const).map(status => {
				link.update({ kind, status: { kind: status, label: status } });
				return mainWindow.getComputedStyle(anchor.querySelector('.chat-rich-link-primary-status')!).color;
			});
			return { kind, colors };
		});
		link.update({ kind: 'pullRequest', status: { kind: 'open', label: 'Open' }, secondaryStatus: { kind: 'pending', label: 'Checks pending' } });
		const pendingChecksColor = mainWindow.getComputedStyle(anchor.querySelector('.chat-rich-link-secondary-status')!).color;
		container.style.setProperty('--vscode-textLink-foreground', '#654321');
		link.update({ kind: 'session', status: { kind: 'pending', label: 'Working' } });

		assert.deepStrictEqual({
			states,
			pendingChecksColor,
			customizedSpinnerColor: mainWindow.getComputedStyle(anchor.querySelector('.monaco-pixel-spinner')!).color,
		}, {
			states: [
				{ kind: 'session', colors: ['rgb(18, 52, 86)', 'rgb(171, 205, 239)', 'rgb(18, 52, 86)'] },
				{ kind: 'chat', colors: ['rgb(18, 52, 86)', 'rgb(171, 205, 239)', 'rgb(18, 52, 86)'] },
			],
			pendingChecksColor: 'rgb(171, 205, 239)',
			customizedSpinnerColor: 'rgb(101, 67, 33)',
		});
	});

	test('renders semantic icons for session and chat pills', () => {
		const sessionAnchor = mainWindow.document.createElement('a');
		const chatAnchor = mainWindow.document.createElement('a');
		const sessionLink = store.add(ChatRichLink.mount(sessionAnchor, mainWindow.document.createElement('span')));
		const chatLink = store.add(ChatRichLink.mount(chatAnchor, mainWindow.document.createElement('span')));

		sessionLink.update({
			kind: 'session',
			title: 'Session',
			status: { kind: 'success', label: 'Completed' },
		});
		chatLink.update({
			kind: 'chat',
			title: 'New Chat',
			status: { kind: 'success', label: 'Completed' },
		});

		assert.deepStrictEqual({
			sessionIcon: sessionAnchor.firstElementChild?.className,
			chatIcon: chatAnchor.firstElementChild?.className,
		}, {
			sessionIcon: 'chat-rich-link-icon codicon codicon-agent-compact',
			chatIcon: 'chat-rich-link-icon codicon codicon-comment-discussion',
		});
	});

	test('renders compact non-success status indicators', () => {
		const pendingAnchor = mainWindow.document.createElement('a');
		const warningAnchor = mainWindow.document.createElement('a');
		const errorAnchor = mainWindow.document.createElement('a');
		const completedAnchor = mainWindow.document.createElement('a');
		const pendingLink = store.add(ChatRichLink.mount(pendingAnchor, mainWindow.document.createElement('span')));
		const warningLink = store.add(ChatRichLink.mount(warningAnchor, mainWindow.document.createElement('span')));
		const errorLink = store.add(ChatRichLink.mount(errorAnchor, mainWindow.document.createElement('span')));
		const completedLink = store.add(ChatRichLink.mount(completedAnchor, mainWindow.document.createElement('span')));

		pendingLink.update({ kind: 'session', title: 'Working', status: { kind: 'pending', label: 'Working' } });
		warningLink.update({ kind: 'session', title: 'Needs input', status: { kind: 'warning', label: 'Needs input' } });
		errorLink.update({ kind: 'chat', title: 'Failed chat', status: { kind: 'error', label: 'Error' } });
		completedLink.update({ kind: 'chat', title: 'Completed chat', status: { kind: 'success', label: 'Completed' } });

		assert.deepStrictEqual({
			pending: {
				status: pendingAnchor.dataset.chatRichLinkStatus,
				spinner: pendingAnchor.querySelector('.chat-rich-link-primary-status .monaco-pixel-spinner') !== null,
			},
			warning: {
				status: warningAnchor.dataset.chatRichLinkStatus,
				spinner: warningAnchor.querySelector('.chat-rich-link-primary-status .monaco-pixel-spinner') !== null,
			},
			error: {
				status: errorAnchor.dataset.chatRichLinkStatus,
				icon: errorAnchor.querySelector('.chat-rich-link-primary-status .chat-rich-link-status-icon')?.className,
			},
			completed: {
				status: completedAnchor.dataset.chatRichLinkStatus,
				icon: completedAnchor.querySelector('.chat-rich-link-primary-status .chat-rich-link-status-icon')?.className,
			},
		}, {
			pending: { status: 'pending', spinner: true },
			warning: { status: 'warning', spinner: true },
			error: { status: 'error', icon: 'chat-rich-link-status-icon codicon codicon-error-compact' },
			completed: { status: 'success', icon: 'chat-rich-link-status-icon codicon codicon-pass-filled-compact' },
		});
	});

	test('keeps compact icons and semantic status colors inside the workbench', () => {
		const workbench = mainWindow.document.body.appendChild(mainWindow.document.createElement('div'));
		store.add({ dispose: () => workbench.remove() });
		workbench.className = 'monaco-workbench';
		workbench.style.setProperty('--vscode-codiconFontSize-compact', '12px');
		workbench.style.setProperty('--vscode-icon-foreground', 'rgb(1, 2, 3)');
		workbench.style.setProperty('--vscode-charts-green', 'rgb(0, 128, 0)');
		const anchor = workbench.appendChild(mainWindow.document.createElement('a'));
		const link = store.add(ChatRichLink.mount(anchor, mainWindow.document.createElement('span')));
		link.update({ kind: 'session', title: 'Session', status: { kind: 'success', label: 'Completed' } });

		const kindIcon = mainWindow.getComputedStyle(anchor.querySelector('.chat-rich-link-icon')!);
		const statusIcon = mainWindow.getComputedStyle(anchor.querySelector('.chat-rich-link-status-icon')!);
		assert.deepStrictEqual({
			kindIcon: { fontSize: kindIcon.fontSize, color: kindIcon.color },
			statusIcon: { fontSize: statusIcon.fontSize, color: statusIcon.color },
		}, {
			kindIcon: { fontSize: '12px', color: 'rgb(1, 2, 3)' },
			statusIcon: { fontSize: '12px', color: 'rgb(0, 128, 0)' },
		});
	});

	test('matches file pills in sent messages instead of taking the markdown link color', () => {
		const workbench = mainWindow.document.body.appendChild(mainWindow.document.createElement('div'));
		store.add({ dispose: () => workbench.remove() });
		workbench.className = 'monaco-workbench';
		workbench.style.color = 'rgb(10, 20, 30)';
		workbench.style.setProperty('--vscode-strokeThickness', '1px');
		workbench.style.setProperty('--vscode-textLink-foreground', 'rgb(0, 0, 255)');
		workbench.style.setProperty('--vscode-chat-requestBorder', 'rgb(40, 50, 60)');
		const markdown = workbench.appendChild(mainWindow.document.createElement('div'));
		markdown.className = 'interactive-item-container';
		const value = markdown.appendChild(mainWindow.document.createElement('div'));
		value.className = 'value';
		const paragraph = value.appendChild(mainWindow.document.createElement('div')).appendChild(mainWindow.document.createElement('p'));
		(paragraph.parentElement as HTMLElement).className = 'rendered-markdown';
		const filePill = paragraph.appendChild(mainWindow.document.createElement('a'));
		filePill.className = 'chat-inline-anchor-widget';
		const richLinkAnchor = paragraph.appendChild(mainWindow.document.createElement('a'));
		const link = store.add(ChatRichLink.mount(richLinkAnchor, mainWindow.document.createElement('span')));
		link.update({ kind: 'session', title: 'Session' });

		const filePillStyle = mainWindow.getComputedStyle(filePill);
		const richLinkStyle = mainWindow.getComputedStyle(richLinkAnchor);
		assert.deepStrictEqual({
			filePillColor: filePillStyle.color,
			richLinkColor: richLinkStyle.color,
			richLinkBackground: richLinkStyle.backgroundColor,
			richLinkBorder: richLinkStyle.borderTopColor,
		}, {
			filePillColor: 'rgb(10, 20, 30)',
			richLinkColor: 'rgb(10, 20, 30)',
			richLinkBackground: 'rgba(0, 0, 0, 0)',
			richLinkBorder: 'rgb(40, 50, 60)',
		});
	});

	test('does not own link activation behavior', () => {
		const anchor = mainWindow.document.createElement('a');
		store.add(ChatRichLink.mount(anchor, mainWindow.document.createElement('span')));

		assert.deepStrictEqual({
			altClickNotCanceled: anchor.dispatchEvent(new mainWindow.MouseEvent('click', { altKey: true, bubbles: true, cancelable: true })),
			altEnterNotCanceled: anchor.dispatchEvent(new mainWindow.KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, altKey: true, bubbles: true, cancelable: true })),
		}, {
			altClickNotCanceled: true,
			altEnterNotCanceled: true,
		});
	});
});
