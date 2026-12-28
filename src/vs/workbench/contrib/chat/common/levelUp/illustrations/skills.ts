/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../../../nls.js';
import { bar, bars, CHAT, codeLine, composer, CONTENT_TOP, EDITOR, EDITOR_TOP, editorWindow, g, icon, IllustrationBuilder, pill, rect, tabLabel, TAB_WIDTH, textBlock, textRequest, textRequestHeight, typing, ILevelUpIllustration } from './illustrationKit.js';

/**
 * The user explains in a long request, again and again, how to write the release notes. The steps
 * become a skill, and from then on a short request is enough: the agent picks up the skill on its own.
 */
export default function skillsIllustration(): ILevelUpIllustration {
	const builder = new IllustrationBuilder(12);
	const right = CHAT.x + CHAT.width - 8;
	const left = CHAT.x + 8;
	const row = (index: number) => EDITOR_TOP + index * 12;
	const skillName = 'release-notes';
	const becomesSkill = 3.6;
	const longPrompt = localize('copilotPowerUser.skills.longPrompt', "Write the release notes: list the pull requests merged since the last release, group them by feature, and link each one to its issue.");
	const promptHeight = textRequestHeight(4);
	const second = 76 + promptHeight + 30;
	const skillLines = [
		{ text: '---', classes: 'muted' },
		{ text: `name: ${skillName}`, classes: '' },
		{ text: localize('copilotPowerUser.skills.description', "description: Write the release notes"), classes: '' },
		{ text: '---', classes: 'muted' },
		{ text: localize('copilotPowerUser.skills.step1', "1. List the pull requests merged since the last release"), classes: '' },
		{ text: localize('copilotPowerUser.skills.step2', "2. Group them by feature"), classes: '' },
		{ text: localize('copilotPowerUser.skills.step3', "3. Link each one to its issue"), classes: '' },
		{ text: localize('copilotPowerUser.skills.step4', "4. Keep every entry to one line"), classes: '' },
	];

	builder.add(
		editorWindow(),
		composer(),

		// The editor changes from code to the new skill
		g(builder.fadeOut(becomesSkill + 0.3, 0.2),
			tabLabel('app.ts'),
			codeLine(row(0), 0, 100),
			codeLine(row(1), 1, 130),
			codeLine(row(2), 1, 90),
			codeLine(row(3), 0, 24),
		),
		g(builder.fadeIn(becomesSkill + 0.5, 0, 0.2),
			rect(EDITOR.x + 1, CONTENT_TOP, TAB_WIDTH, 18, 'canvas'),
			tabLabel('SKILL.md', 'lightbulb'),
			...skillLines.map((line, index) => textBlock(EDITOR.x + 14, EDITOR_TOP - 4 + index * 13, EDITOR.width - 24, line.text, 1, line.classes)),
			...skillLines.map((_, index) => typing(builder, becomesSkill + 0.7 + index * 0.3, 0.35, EDITOR.x + 12, EDITOR_TOP - 5 + index * 13, EDITOR.width - 20, 13, 'editor')),
		),

		// The same long request, twice, turns into the skill
		g(builder.animate([
			{ at: becomesSkill, style: 'opacity: 1; transform: translate(0px, 0px) scale(1)' },
			{ at: becomesSkill + 0.6, style: 'opacity: 0; transform: translate(-150px, -10px) scale(0.5)' },
		]),
			g(builder.fadeIn(0.3), textRequest(right, 76, right - left, longPrompt, 4)),
			g(builder.type(0.9), bars(left, 76 + promptHeight + 8, [150])),
			g(builder.type(1.1), bars(left, 76 + promptHeight + 16, [110])),
			g(builder.fadeIn(1.9), textRequest(right, second, right - left, longPrompt, 4)),
			g(builder.type(2.5), bars(left, second + promptHeight + 8, [140])),
			g(builder.type(2.7), bars(left, second + promptHeight + 16, [96])),
		),

		// From now on, a short request is enough
		g(builder.fadeIn(6.6), textRequest(right, 76, right - left, localize('copilotPowerUser.skills.prompt', "Write the release notes"))),
		g(builder.fadeIn(7.2), pill(left, 100, 170, skillName, { icon: 'lightbulb', classes: 'accent' })),
		g(builder.type(7.6), bars(left, 124, [150])),
		...[120, 96, 132].map((width, index) => g(builder.fadeIn(8.1 + index * 0.5, 0, 0.25),
			icon('check', left, 134 + index * 12, 9, 'glyph muted'),
			g(builder.type(8.1 + index * 0.5, 0.4), bar(left + 14, 137 + index * 12, width)),
		)),
	);

	return builder.build();
}
