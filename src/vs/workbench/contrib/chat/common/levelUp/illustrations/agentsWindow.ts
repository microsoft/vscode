/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../../../nls.js';
import { agentsWindow, bar, FIRST_SESSION_ROW, g, icon, IllustrationBuilder, MAIN, newSessionButton, outline, pills, request, SESSION_ROW_HEIGHT, sessionSelection, sessionStatus, SESSIONS, textBlock, ILevelUpIllustration } from './illustrationKit.js';

/**
 * The user starts three sessions in three projects, one after the other, without waiting, and they
 * work at the same time. When one of them needs an answer, the user gives it and the session
 * continues, until all three are done.
 */
export default function agentsWindowIllustration(): ILevelUpIllustration {
	const builder = new IllustrationBuilder(11);
	const column = { left: MAIN.x + 22, right: MAIN.x + MAIN.width - 22 };
	const top = FIRST_SESSION_ROW - 8;
	const row = (index: number) => FIRST_SESSION_ROW + index * SESSION_ROW_HEIGHT;
	const started = [0.2, 1.4, 2.6];
	const answer = 6.5;
	const sessionRow = (y: number, titleWidth: number, project: string) => bar(SESSIONS.x + 28, y + 8, titleWidth, 'bar strong')
		+ icon('folder', SESSIONS.x + 28, y + 15, 8, 'glyph muted')
		+ textBlock(SESSIONS.x + 39, y + 13, SESSIONS.width - 48, project, 1, 'muted');
	const conversation = (requestWidths: number[], responseWidths: number[], at: number) => g(undefined,
		request(column.right, top, requestWidths),
		...responseWidths.map((width, index) => g(builder.type(at + 0.3 + index * 0.25), bar(column.left, top + requestWidths.length * 8 + 18 + index * 8, width))),
	);

	builder.add(
		agentsWindow(localize('copilotPowerUser.agentsWindowTitle', "Agents")),
		g(builder.press(1.2), g(builder.press(2.4), newSessionButton())),

		// The selection follows the session the user looks at
		g(builder.fadeIn(started[0], 0), g(builder.move([[1.4, 0, 0], [1.5, 0, SESSION_ROW_HEIGHT], [2.6, 0, SESSION_ROW_HEIGHT], [2.7, 0, 2 * SESSION_ROW_HEIGHT], [5.7, 0, 2 * SESSION_ROW_HEIGHT], [5.8, 0, SESSION_ROW_HEIGHT]]), sessionSelection(row(0)))),

		// Three sessions that work in parallel
		g(builder.fadeIn(started[0]), sessionRow(row(0), 70, 'my-app'), sessionStatus(builder, row(0), { start: started[0], done: 4.0 })),
		g(builder.fadeIn(started[1]), sessionRow(row(1), 86, 'website'), sessionStatus(builder, row(1), { start: started[1], done: 9.2, waiting: { from: 4.8, to: answer + 0.1 } })),
		g(builder.fadeIn(started[2]), sessionRow(row(2), 58, 'docs'), sessionStatus(builder, row(2), { start: started[2], done: 7.6 })),

		// What the selected session shows
		g(builder.showBetween(started[0], started[1] - 0.15, 0.15), conversation([150, 96], [220, 180], started[0])),
		g(builder.showBetween(started[2], 5.6, 0.15), conversation([120], [200, 150, 176], started[2])),
		g(builder.animate([
			{ at: started[1], style: 'opacity: 0' },
			{ at: started[1] + 0.15, style: 'opacity: 1' },
			{ at: started[2] - 0.15, style: 'opacity: 1' },
			{ at: started[2], style: 'opacity: 0' },
			{ at: 5.7, style: 'opacity: 0' },
			{ at: 5.85, style: 'opacity: 1' },
		]),
			request(column.right, top, [170, 64]),
			bar(column.left, top + 34, 210),
			bar(column.left, top + 42, 150),
			// The question, until the user answers it
			g(builder.showBetween(4.8, answer + 0.2),
				outline(column.left, top + 56, column.right - column.left, 54, 'raised', 4),
				bar(column.left + 8, top + 64, 180, 'bar strong'),
				bar(column.left + 8, top + 72, 120),
				pills(column.left + 8, top + 86, 200, [
					{ label: localize('copilotPowerUser.agentsWindow.allow', "Allow"), classes: `accent ${builder.press(answer)}` },
					{ label: localize('copilotPowerUser.agentsWindow.skip', "Skip") },
				]),
			),
			...[200, 168, 120].map((width, index) => g(builder.type(answer + 0.6 + index * 0.5), bar(column.left, top + 60 + index * 8, width))),
		),

		builder.pointer([
			[0.8, 200, 140],
			[1.2, SESSIONS.x + 60, 66],
			[2.4, SESSIONS.x + 60, 66],
			[5.6, SESSIONS.x + 80, row(1) + 14],
			[answer, column.left + 26, top + 95],
		], answer + 0.5),
	);

	return builder.build();
}
