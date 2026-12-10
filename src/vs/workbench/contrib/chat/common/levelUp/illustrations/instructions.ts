/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../../../nls.js';
import { bars, CHAT, codeLine, composer, CONTENT_TOP, EDITOR, EDITOR_TOP, editorWindow, g, IllustrationBuilder, pill, rect, TAB_WIDTH, tabLabel, textBlock, textRequest, typing, ILevelUpIllustration } from './illustrationKit.js';

/**
 * The agent answers with a very long explanation. The user adds an instruction to keep responses
 * short and simple, and the agent follows it in the next answer, without being asked again.
 */
export default function instructionsIllustration(): ILevelUpIllustration {
	const builder = new IllustrationBuilder(11);
	const right = CHAT.x + CHAT.width - 8;
	const left = CHAT.x + 8;
	const row = (index: number) => EDITOR_TOP + index * 12;
	const file = 'my.instructions.md';
	const written = 3.4;
	const rule = localize('copilotPowerUser.instructions.rule', "- Keep responses short and simple");
	const longAnswer = [176, 160, 182, 140, 170, 152, 180, 124, 166, 148, 96];

	builder.add(
		editorWindow(),
		composer(),

		// The editor changes from code to the user's instructions
		g(builder.fadeOut(written, 0.2),
			tabLabel('app.ts'),
			codeLine(row(0), 0, 100),
			codeLine(row(1), 1, 130),
			codeLine(row(2), 1, 90),
			codeLine(row(3), 2, 120),
			codeLine(row(4), 1, 60),
			codeLine(row(5), 0, 24),
		),
		g(builder.fadeIn(written + 0.2, 0, 0.2),
			rect(EDITOR.x + 1, CONTENT_TOP, TAB_WIDTH, 18, 'canvas'),
			tabLabel(file, 'book'),
			textBlock(EDITOR.x + 14, EDITOR_TOP - 4, EDITOR.width - 28, localize('copilotPowerUser.instructions.heading', "# How I like to work"), 1, 'strong'),
			textBlock(EDITOR.x + 14, EDITOR_TOP + 14, EDITOR.width - 28, rule),
			typing(builder, written + 0.6, 1.1, EDITOR.x + 12, EDITOR_TOP + 13, EDITOR.width - 20, 13, 'editor'),
		),

		// A question, and a very long answer
		g(builder.fadeIn(0.3), textRequest(right, 76, right - left, localize('copilotPowerUser.instructions.firstPrompt', "How does the login flow work?"))),
		...longAnswer.map((width, index) => g(builder.type(0.8 + index * 0.17, 0.25), bars(left, 104 + index * 8, [width]))),

		// The next question uses the instructions, and gets a short answer
		g(builder.fadeIn(5.6), textRequest(right, 196, right - left, localize('copilotPowerUser.instructions.secondPrompt', "And how does sign out work?"))),
		g(builder.fadeIn(6.2), pill(left, 220, 150, file, { icon: 'book', classes: 'selected' })),
		g(builder.type(6.7, 0.4), bars(left, 242, [150])),
		g(builder.type(7.0, 0.3), bars(left, 250, [92])),
	);

	return builder.build();
}
