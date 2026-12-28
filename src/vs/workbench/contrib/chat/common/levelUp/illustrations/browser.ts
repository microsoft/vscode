/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../../../nls.js';
import { bar, bars, CHAT, codeLine, composer, COMPOSER_HEIGHT, CONTENT_TOP, EDITOR, EDITOR_TOP, editorWindow, g, icon, IllustrationBuilder, line, outline, pill, rect, tabLabel, TAB_WIDTH, textBlock, textRequest, typing, ILevelUpIllustration, WINDOW_BOTTOM } from './illustrationKit.js';

/**
 * Asked to test its work, the agent builds a form, opens it in the integrated browser and tries it
 * out. It finds a bug, fixes it and checks the form again. Then the user, who sees the same browser,
 * points at the form's button, asks to make it bigger and green, and the agent changes it.
 */
export default function browserIllustration(): ILevelUpIllustration {
	const builder = new IllustrationBuilder(16.5);
	const right = CHAT.x + CHAT.width - 8;
	const left = CHAT.x + 8;
	const row = (index: number) => EDITOR_TOP + index * 12;
	const url = 'localhost:3000';
	const opened = 1.5;
	const reload = 5.8;
	const toolbarY = CONTENT_TOP + 18;
	const pageY = toolbarY + 22;
	const field = (index: number) => ({ x: EDITOR.x + 20, y: pageY + 46 + index * 30, width: 150, height: 16 });
	const button = { x: EDITOR.x + 20, y: pageY + 114, width: 60, height: 16 };
	const inspect = { x: EDITOR.x + 114, y: toolbarY + 3, size: 14 };
	const composerY = WINDOW_BOTTOM - COMPOSER_HEIGHT - 8;
	const selecting = 9.55;
	const selected = 10.7;
	const sent = 12.7;
	const changed = 14.2;
	const prompt = localize('copilotPowerUser.browser.elementPrompt', "Make this button bigger and green");
	const elementLabel = localize('copilotPowerUser.browser.element', "Submit button");
	const bigger = { x: button.x - 1, y: button.y - 2, width: 80, height: 20 };
	const ring = (target: { x: number; y: number; width: number; height: number }, from: number, to: number) =>
		g(builder.showBetween(from, to, 0.15), outline(target.x - 2, target.y - 2, target.width + 4, target.height + 4, 'focus-ring', 5));
	const typed = (index: number, at: number, until?: number) => {
		const typing = g(builder.type(at, 0.35), bar(field(index).x + 6, field(index).y + 6, index === 0 ? 70 : 92, 'bar strong'));
		return until === undefined ? typing : g(builder.fadeOut(until, 0.15), typing);
	};

	builder.add(
		editorWindow(),
		composer(),

		// The agent writes the form, then opens it
		g(builder.fadeOut(opened, 0.2),
			tabLabel('form.tsx'),
			codeLine(row(0), 0, 100),
			codeLine(row(1), 1, 130),
			g(builder.fadeIn(0.6, 0), codeLine(row(2), 2, 96, 'added')),
			g(builder.fadeIn(0.9, 0), codeLine(row(3), 2, 120, 'added')),
			g(builder.fadeIn(1.2, 0), codeLine(row(4), 1, 60, 'added')),
		),
		g(builder.fadeIn(opened + 0.1, 0, 0.2),
			rect(EDITOR.x + 1, CONTENT_TOP, TAB_WIDTH, 18, 'canvas'),
			tabLabel(url, 'globe'),
			outline(EDITOR.x + 8, toolbarY + 3, 100, 14, 'raised', 7),
			icon('globe', EDITOR.x + 14, toolbarY + 6, 8, 'glyph muted'),
			bar(EDITOR.x + 26, toolbarY + 8, 56),
			icon('inspect', inspect.x + 2.5, inspect.y + 2.5, 9, 'glyph'),
			pill(EDITOR.x + 134, toolbarY + 2.5, EDITOR.width - 142, localize('copilotPowerUser.browser.share', "Share with Agent"), { icon: 'shareWindow', classes: 'accent', align: 'end' }),
			line(EDITOR.x, pageY - 3.5, EDITOR.x + EDITOR.width, pageY - 3.5),
		),

		// The page, which reloads after the fix
		g(builder.animate([
			{ at: opened + 0.3, style: 'opacity: 0' },
			{ at: opened + 0.6, style: 'opacity: 1' },
			{ at: reload, style: 'opacity: 1' },
			{ at: reload + 0.15, style: 'opacity: 0.2' },
			{ at: reload + 0.45, style: 'opacity: 1' },
			{ at: changed - 0.3, style: 'opacity: 1' },
			{ at: changed - 0.15, style: 'opacity: 0.2' },
			{ at: changed + 0.15, style: 'opacity: 1' },
		]),
			rect(EDITOR.x + 1, pageY - 3, EDITOR.width - 2, 14, 'side'),
			bar(EDITOR.x + 10, pageY + 2, 36, 'bar strong'),
			bar(EDITOR.x + 20, pageY + 20, 96, 'bar strong', 6),
			...[0, 1].map(index => bar(field(index).x, field(index).y - 7, index === 0 ? 34 : 52, 'bar faint')
				+ outline(field(index).x, field(index).y, field(index).width, field(index).height, 'raised', 3)),
			g(builder.animate([3.6, 7.4].flatMap(at => [
				{ at, style: 'transform: scale(1)' },
				{ at: at + 0.12, style: 'transform: scale(0.92)' },
				{ at: at + 0.3, style: 'transform: scale(1)' },
			])), rect(button.x, button.y, button.width, button.height, 'bar strong', 3)),
		),

		// First try: the agent fills in the form and finds a bug
		ring(field(0), 2.3, 2.8), typed(0, 2.4, reload),
		ring(field(1), 2.9, 3.4), typed(1, 3.0, reload),
		ring(button, 3.5, 3.9),
		g(builder.showBetween(4.0, reload),
			outline(field(1).x, field(1).y, field(1).width, field(1).height, 'error-stroke', 3),
			icon('error', field(1).x, field(1).y + 19, 8, 'glyph removed'),
			bar(field(1).x + 12, field(1).y + 21, 96, 'removed'),
		),

		// Second try, after the fix: it works
		ring(field(0), 6.3, 6.7), typed(0, 6.4),
		ring(field(1), 6.8, 7.2), typed(1, 6.9),
		ring(button, 7.3, 7.7),
		g(builder.fadeOut(changed - 0.3, 0.15), g(builder.fadeIn(7.8, 0), icon('passFilled', button.x + button.width + 8, button.y + 3, 10, 'glyph added'), bar(button.x + button.width + 22, button.y + 6, 60, 'added'))),

		// After the user's request, the button is bigger and green, and still works
		g(builder.fadeIn(changed, 0, 0.3), rect(bigger.x, bigger.y, bigger.width, bigger.height, 'added', 4)),
		g(builder.fadeIn(changed + 0.6, 0), icon('passFilled', bigger.x + bigger.width + 8, button.y + 3, 10, 'glyph added'), bar(bigger.x + bigger.width + 22, button.y + 6, 52, 'added')),

		// The user points at the form's button and adds it to chat
		g(builder.showBetween(selecting, selected, 0.15),
			rect(inspect.x, inspect.y, inspect.size, inspect.size, 'accent-fill', 3),
			icon('inspect', inspect.x + 2.5, inspect.y + 2.5, 9, 'glyph on-accent'),
		),
		g(builder.showBetween(10.1, selected + 0.4, 0.15),
			outline(button.x - 2, button.y - 2, button.width + 4, button.height + 4, 'accent-stroke', 4),
			pill(button.x - 2, button.y - 18, 80, 'button', { classes: 'accent', height: 13 }),
		),
		g(builder.fadeOut(sent, 0.15),
			g(builder.fadeIn(selected + 0.2), pill(left + 6, composerY + 4, 120, elementLabel, { icon: 'inspect', height: 12 })),
			textBlock(left + 8, composerY + 16, CHAT.width - 44, prompt),
			typing(builder, selected + 0.6, 1.1, left + 6, composerY + 15, CHAT.width - 40, 13, 'widget'),
		),
		g(builder.showBetween(sent - 0.25, sent + 0.15, 0.1), g(builder.press(sent - 0.2), icon('send', right - 16, composerY + 15, 10, 'glyph accent'))),
		builder.pointer([
			[8.9, 200, 250],
			[9.4, inspect.x + 8, inspect.y + 8],
			[9.8, inspect.x + 8, inspect.y + 8],
			[10.3, button.x + 34, button.y + 9],
			[selected + 0.3, button.x + 34, button.y + 9],
		], selected + 0.3),

		// The conversation
		g(builder.fadeIn(0.2), textRequest(right, 76, CHAT.width - 24, localize('copilotPowerUser.browser.request', "Build a signup form, and test every change in the browser"), 2)),
		g(builder.type(0.6), bars(left, 110, [150])),
		g(builder.type(0.9), bars(left, 118, [110])),
		g(builder.fadeIn(opened), pill(left, 128, 150, url, { icon: 'globe' })),
		g(builder.fadeIn(4.4, 0), icon('error', left, 151, 9, 'glyph removed'), g(builder.type(4.4), bar(left + 14, 153.5, 120))),
		g(builder.type(4.9), bars(left, 168, [146])),
		g(builder.type(5.2), bars(left, 176, [100])),
		g(builder.fadeIn(8.2), pill(left, 188, right - left, localize('copilotPowerUser.browser.tested', "Tested in the browser"), { icon: 'passFilled', classes: 'added' })),

		// The user's request about the selected element
		g(builder.fadeIn(sent + 0.1), pill(left, 212, right - left, elementLabel, { icon: 'inspect', align: 'end' }), textRequest(right, 230, right - left, prompt)),
		g(builder.type(sent + 0.7), bars(left, 254, [150])),
		g(builder.type(sent + 1.0), bars(left, 262, [100])),
	);

	return builder.build();
}
