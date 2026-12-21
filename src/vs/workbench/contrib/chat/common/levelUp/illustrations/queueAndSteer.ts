/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../../../nls.js';
import { bar, bars, CHAT, codeLine, COMPOSER_HEIGHT, EDITOR_TOP, editorWindow, g, icon, IllustrationBuilder, menu, outline, pill, progressRing, rect, request, ILevelUpIllustration, WINDOW_BOTTOM } from './illustrationKit.js';

/**
 * While the agent works, the user types a follow-up, opens the menu of the send button and adds the
 * message to the queue, then steers with another one. The steering message joins the running
 * request, and the queued one runs when that request is done.
 */
export default function queueAndSteerIllustration(): ILevelUpIllustration {
	const builder = new IllustrationBuilder(12);
	const right = CHAT.x + CHAT.width - 8;
	const left = CHAT.x + 8;
	const row = (index: number) => EDITOR_TOP + index * 12;
	const steering = localize('copilotPowerUser.queue.steering', "Steering");
	const queued = localize('copilotPowerUser.queue.queued', "Queued");
	const steerWithMessage = localize('copilotPowerUser.queue.steerWithMessage', "Steer with Message");
	const addToQueue = localize('copilotPowerUser.queue.addToQueue', "Add to Queue");
	const firstDone = 7.8;
	const queuedSent = 8.3;
	const secondDone = 11;
	// While the input has a follow-up, the send button becomes a split button with a menu.
	const typing = [{ from: 1.2, to: 2.9 }, { from: 3.6, to: 4.95 }];
	const menuOpen = [{ from: 2.2, to: 2.85 }, { from: 4.2, to: 4.9 }];
	const composerY = WINDOW_BOTTOM - COMPOSER_HEIGHT - 8;
	const split = { x: right - 38, y: composerY + 11, width: 34, height: 14 };
	const chevron = { x: split.x + 19, y: split.y + 2.5 };
	const menuWidth = 138;
	const menuY = composerY - 41;

	builder.add(
		editorWindow('app.ts'),
		outline(left, composerY, CHAT.width - 16, COMPOSER_HEIGHT, 'raised', 4),
		g(builder.animate(typing.flatMap(({ from, to }) => [
			{ at: from, style: 'opacity: 1' },
			{ at: from + 0.1, style: 'opacity: 0' },
			{ at: to, style: 'opacity: 0' },
			{ at: to + 0.15, style: 'opacity: 1' },
		])), icon('send', right - 16, composerY + 15, 10, 'glyph muted')),
		...typing.map(({ from, to }) => g(builder.showBetween(from, to, 0.15),
			rect(split.x, split.y, split.width, split.height, 'accent-fill', 3),
			icon('add', split.x + 4, split.y + 2.5, 9, 'glyph on-accent'),
			rect(split.x + 16.5, split.y + 3, 1, split.height - 6, 'bar on-accent'),
		)),
		...typing.map(({ from, to }, index) => g(builder.showBetween(from, to, 0.15),
			g(builder.press(menuOpen[index].from - 0.15), icon('chevronDown', chevron.x, chevron.y, 9, 'glyph on-accent')),
		)),
		...menuOpen.map(({ from, to }) => g(builder.showBetween(from - 0.05, to, 0.1), outline(chevron.x - 2.5, split.y - 1.5, 14, split.height + 3, 'focus-ring', 3))),
		codeLine(row(0), 0, 100),
		codeLine(row(1), 1, 130),
		codeLine(row(2), 1, 90),
		codeLine(row(3), 0, 24),
		g(builder.fadeIn(1.0, 0), codeLine(row(4), 0, 110, 'added')),
		g(builder.fadeIn(2.0, 0), codeLine(row(5), 1, 84, 'added')),
		g(builder.fadeIn(3.2, 0), codeLine(row(6), 1, 120, 'added')),
		g(builder.fadeIn(6.3, 0), codeLine(row(7), 1, 70, 'added')),
		g(builder.fadeIn(6.9, 0), codeLine(row(8), 2, 132, 'added')),
		g(builder.fadeIn(9.5, 0), codeLine(row(9), 0, 96, 'added')),

		// The running request
		g(builder.fadeIn(0.2), request(right, 78, [124, 84])),
		g(builder.fadeOut(firstDone), g(builder.spin(0.4, firstDone), progressRing(left + 4, 112, 3.5))),
		g(builder.fadeIn(firstDone, 0), icon('check', left, 107, 9, 'glyph muted')),
		g(builder.type(0.9), bars(left + 14, 110, [150])),
		g(builder.type(1.6), bars(left + 14, 118, [116])),

		// The steering message joins the running request after its next step
		g(builder.fadeIn(5.6), request(right, 128, [96]), pill(left, 128.5, right - 112 - left - 4, steering, { align: 'end', classes: 'plain' })),
		g(builder.type(6.1), bars(left + 14, 152, [140])),
		g(builder.type(6.6), bars(left + 14, 160, [120])),
		g(builder.type(7.1), bars(left + 14, 168, [76])),

		// The queued message runs when the request is done
		g(builder.fadeIn(queuedSent), request(right, 182, [110]), pill(left, 182.5, right - 126 - left - 4, queued, { align: 'end', classes: 'plain' })),
		g(builder.fadeIn(queuedSent + 0.3, 0), g(builder.fadeOut(secondDone), g(builder.spin(queuedSent + 0.3, secondDone), progressRing(left + 4, 210, 3.5)))),
		g(builder.fadeIn(secondDone, 0), icon('check', left, 205, 9, 'glyph muted')),
		g(builder.type(9.0), bars(left + 14, 208, [130])),
		g(builder.type(9.7), bars(left + 14, 216, [88])),

		// Pending messages above the input
		g(builder.showBetween(3.0, queuedSent - 0.3), pendingMessage(240, queued, 120)),
		g(builder.showBetween(5.0, 5.5), pendingMessage(212, steering, 92)),

		// Typing the two messages, and sending them from the menu of the send button
		g(builder.fadeOut(2.9, 0.15), g(builder.type(1.1, 0.6), bar(left + 8, composerY + 10, 110, 'bar strong'))),
		g(builder.fadeOut(4.95, 0.15), g(builder.type(3.5, 0.5), bar(left + 8, composerY + 10, 92, 'bar strong'))),
		menu(builder, right - menuWidth, menuY, menuWidth, [addToQueue, steerWithMessage], [
			{ from: menuOpen[0].from, to: menuOpen[0].to, highlight: 0, highlightAt: 2.55 },
			{ from: menuOpen[1].from, to: menuOpen[1].to, highlight: 1, highlightAt: 4.55 },
		]),
		builder.pointer([
			[1.5, 430, 200],
			[1.95, chevron.x + 5, chevron.y + 6],
			[2.2, chevron.x + 5, chevron.y + 6],
			[2.5, right - 70, menuY + 11],
			[3.2, 430, 214],
			[3.95, chevron.x + 5, chevron.y + 6],
			[4.2, chevron.x + 5, chevron.y + 6],
			[4.5, right - 70, menuY + 27],
			[5.2, 430, 214],
		], 5.2),
	);

	return builder.build();
}

function pendingMessage(y: number, label: string, width: number): string {
	const left = CHAT.x + 8;
	return outline(left, y, CHAT.width - 16, 26, 'raised', 4)
		+ pill(left + 6, y + 2, 120, label, { classes: 'plain', height: 11 })
		+ bar(left + 6, y + 16, width, 'bar strong');
}
