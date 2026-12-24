/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../../../nls.js';
import { bars, CHAT, codeLine, composer, COMPOSER_HEIGHT, CONTENT_TOP, EDITOR, EDITOR_TOP, editorWindow, g, icon, IllustrationBuilder, line, menu, pill, progressRing, rect, TAB_WIDTH, tabLabel, textBlock, textRequest, typing, ILevelUpIllustration, WINDOW_BOTTOM } from './illustrationKit.js';

/**
 * A chat moves from the Chat view into the editor area. The Chat view is free again, so the user
 * starts a second chat there, and both chats work side by side.
 */
export default function chatEditorsIllustration(): ILevelUpIllustration {
	const builder = new IllustrationBuilder(11);
	const right = CHAT.x + CHAT.width - 8;
	const left = CHAT.x + 8;
	const row = (index: number) => EDITOR_TOP + index * 12;
	const composerY = WINDOW_BOTTOM - COMPOSER_HEIGHT - 8;
	const moved = 3.0;
	// Centers the chat in the editor area, which is wider than the Chat view
	const offset = EDITOR.x + EDITOR.width / 2 - (left + right) / 2;
	const firstDone = 7.4;
	const sent = 5.0;
	const secondDone = 9.6;
	const firstPrompt = localize('copilotPowerUser.chatEditors.firstPrompt', "Fix the failing login test");
	const secondPrompt = localize('copilotPowerUser.chatEditors.secondPrompt', "Add tests for sign out");
	const moreActions = { x: right - 12, y: CONTENT_TOP + 4 };
	const menuWidth = 150;
	const menuX = right - menuWidth;
	const menuY = CONTENT_TOP + 18;

	builder.add(
		editorWindow(),
		composer(),

		// The file that was open, until the chat takes its place
		g(builder.fadeOut(moved, 0.2),
			codeLine(row(0), 0, 100),
			codeLine(row(1), 1, 130),
			codeLine(row(2), 1, 90),
			codeLine(row(3), 2, 120),
			codeLine(row(4), 0, 24),
		),
		tabLabel('app.ts'),

		// The chat's tab, and its input in the editor area
		g(builder.fadeIn(moved, 0, 0.25),
			rect(EDITOR.x + 0.5, CONTENT_TOP, TAB_WIDTH, 18, 'side'),
			tabLabel('app.ts'),
			rect(EDITOR.x + TAB_WIDTH + 1, CONTENT_TOP, TAB_WIDTH, 18, 'canvas'),
			icon('commentDiscussion', EDITOR.x + TAB_WIDTH + 7, CONTENT_TOP + 4, 10, 'glyph muted'),
			pill(EDITOR.x + TAB_WIDTH + 19, CONTENT_TOP + 1.5, TAB_WIDTH - 22, firstPrompt, { classes: 'plain' }),
			line(EDITOR.x + 2 * TAB_WIDTH + 1.5, CONTENT_TOP, EDITOR.x + 2 * TAB_WIDTH + 1.5, CONTENT_TOP + 18),
			composer(EDITOR.x + 12, EDITOR.width - 24),
		),

		// The first chat, which moves from the Chat view into the editor area
		g(builder.move([[moved, 0, 0], [moved + 0.5, offset, 0]]),
			g(builder.fadeIn(0.2), textRequest(right, 76, right - left, firstPrompt)),
			...[150, 132, 160, 110, 146, 124, 90].map((width, index) => g(builder.type(0.7 + index * (index < 3 ? 0.4 : 0.8), 0.3), bars(left + 14, 104 + index * 8, [width]))),
			g(builder.fadeOut(firstDone, 0.2), g(builder.spin(0.5, firstDone), progressRing(left + 4, 106, 3.5))),
			g(builder.fadeIn(firstDone, 0), icon('check', left, 101, 9, 'glyph added')),
		),

		// Moving the chat with More Actions
		g(builder.press(1.75), icon('ellipsis', moreActions.x - 5, moreActions.y, 10, 'glyph muted')),
		menu(builder, menuX, menuY, menuWidth, [
			localize('copilotPowerUser.chatEditors.moveToEditor', "Move Chat into Editor Area"),
			localize('copilotPowerUser.chatEditors.moveToWindow', "Move Chat into New Window"),
		], [{ from: 1.85, to: 2.75, highlight: 0, highlightAt: 2.35 }]),
		builder.pointer([
			[1.2, 380, 200],
			[1.7, moreActions.x + 1, moreActions.y + 7],
			[2.35, menuX + 60, menuY + 11],
			[2.8, menuX + 60, menuY + 11],
		], 2.8),

		// A second chat in the Chat view, next to the first one
		g(builder.fadeOut(sent, 0.15),
			textBlock(left + 8, composerY + 9, CHAT.width - 44, secondPrompt),
			typing(builder, 3.8, 0.9, left + 6, composerY + 8, CHAT.width - 40, 13, 'widget'),
		),
		g(builder.showBetween(sent - 0.25, sent + 0.15, 0.1), g(builder.press(sent - 0.2), icon('send', right - 16, composerY + 15, 10, 'glyph accent'))),
		g(builder.fadeIn(sent + 0.1), textRequest(right, 76, right - left, secondPrompt)),
		...[146, 120, 158, 104, 136].map((width, index) => g(builder.type(sent + 0.6 + index * 0.8, 0.3), bars(left + 14, 104 + index * 8, [width]))),
		g(builder.fadeIn(sent + 0.3, 0), g(builder.fadeOut(secondDone, 0.2), g(builder.spin(sent + 0.3, secondDone), progressRing(left + 4, 106, 3.5)))),
		g(builder.fadeIn(secondDone, 0), icon('check', left, 101, 9, 'glyph added')),
	);

	return builder.build();
}
