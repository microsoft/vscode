/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../../../nls.js';
import { bar, bars, CHAT, clipped, CodiconName, codeLine, composer, COMPOSER_HEIGHT, CONTENT_TOP, EDITOR, EDITOR_TOP, editorWindow, g, icon, IllustrationBuilder, outline, pill, rect, TAB_WIDTH, tabLabel, text, textRequest, textRequestHeight, ILevelUpIllustration, WINDOW_BOTTOM } from './illustrationKit.js';

interface IConnectorExample {
	readonly name: string;
	readonly icon: CodiconName;
}

/**
 * The user connects Work IQ, Figma and Slack, then works on one task with them: the agent finds
 * what a meeting decided about the checkout page, builds the page from its Figma design, and tells
 * the team on Slack that it's ready.
 */
export default function connectorsIllustration(): ILevelUpIllustration {
	const builder = new IllustrationBuilder(11);
	const right = CHAT.x + CHAT.width - 8;
	const left = CHAT.x + 8;
	const row = (index: number) => EDITOR_TOP + index * 12;
	const connect = localize('copilotPowerUser.connectors.connectButton', "Connect");
	const connected = localize('copilotPowerUser.connectors.connected', "Connected");
	const connectors: readonly IConnectorExample[] = [
		{ name: 'Work IQ', icon: 'mail' },
		{ name: 'Figma', icon: 'symbolColor' },
		{ name: 'Slack', icon: 'commentDiscussion' },
	];
	const connectAt = [0.9, 1.5, 2.1];
	const buttonX = EDITOR.x + 172;
	const buttonWidth = 72;
	const building = 5.6;
	const twoLines = textRequestHeight(2);
	const viewTop = CONTENT_TOP + 18;
	const viewBottom = WINDOW_BOTTOM - COMPOSER_HEIGHT - 12;
	const scroll = 7.0;

	// The conversation, top to bottom
	const meeting = { request: 76, at: 2.8 };
	const meetingAnswer = meeting.request + twoLines + 26;
	const design = { request: meetingAnswer + 22, at: 4.4 };
	const designResult = design.request + twoLines + 26;
	const team = { request: designResult + 38, at: 7.2 };

	builder.add(
		editorWindow(),
		composer(),

		// Connecting the tools
		g(builder.fadeOut(building, 0.2),
			tabLabel(localize('copilotPowerUser.connectors.tab', "Connectors"), 'plug'),
			...connectors.map((connector, index) => {
				const y = EDITOR_TOP + index * 42;
				return outline(EDITOR.x + 12, y, 24, 24, 'raised', 5)
					+ icon(connector.icon, EDITOR.x + 18, y + 6, 12)
					+ text(EDITOR.x + 44, y + 10, connector.name)
					+ bar(EDITOR.x + 44, y + 16, 84)
					+ g(builder.animate([{ at: connectAt[index] + 0.15, style: 'opacity: 1' }, { at: connectAt[index] + 0.3, style: 'opacity: 0' }]),
						g(builder.press(connectAt[index]), pill(buttonX, y + 5, buttonWidth, connect, { classes: 'accent', align: 'end' })))
					+ g(builder.fadeIn(connectAt[index] + 0.3, 0, 0.2), pill(buttonX, y + 5, buttonWidth, connected, { icon: 'check', classes: 'added', align: 'end' }));
			}),
		),
		builder.pointer([
			[0.4, 200, 230],
			[connectAt[0], buttonX + 54, EDITOR_TOP + 13],
			[connectAt[1], buttonX + 54, EDITOR_TOP + 55],
			[connectAt[2], buttonX + 54, EDITOR_TOP + 97],
		], 2.6),

		// The agent builds the page from the design
		g(builder.fadeIn(building + 0.2, 0, 0.2),
			rect(EDITOR.x + 1, CONTENT_TOP, TAB_WIDTH, 18, 'canvas'),
			tabLabel('checkout.tsx'),
			codeLine(row(0), 0, 100),
			codeLine(row(1), 1, 130),
		),
		...[[2, 2, 96], [3, 2, 140], [4, 3, 110], [5, 3, 84], [6, 2, 120], [7, 1, 40]].map(([index, indent, width], line) =>
			g(builder.fadeIn(building + 0.5 + line * 0.2, 0), codeLine(row(index), indent, width, 'added'))),

		clipped('connectors-chat', CHAT.x, viewTop, CHAT.width, viewBottom - viewTop,
			g(builder.move([[scroll, 0, 0], [scroll + 0.4, 0, -52]]),
				// What the meeting decided, from Work IQ
				g(builder.fadeIn(meeting.at), textRequest(right, meeting.request, right - left, localize('copilotPowerUser.connectors.meetingPrompt', "What did we decide about the checkout page in yesterday's meeting?"), 2)),
				g(builder.fadeIn(meeting.at + 0.5), pill(left, meeting.request + twoLines + 6, 150, connectors[0].name, { icon: connectors[0].icon })),
				g(builder.type(meeting.at + 0.8), bars(left, meetingAnswer, [160])),
				g(builder.type(meeting.at + 1.0), bars(left, meetingAnswer + 8, [118])),

				// The page, from the Figma design
				g(builder.fadeIn(design.at), textRequest(right, design.request, right - left, localize('copilotPowerUser.connectors.designPrompt', "Build the new checkout page from the Figma design"), 2)),
				g(builder.fadeIn(design.at + 0.5), pill(left, design.request + twoLines + 6, 150, connectors[1].name, { icon: connectors[1].icon })),
				g(builder.fadeIn(design.at + 0.8),
					outline(left, designResult, 56, 28, 'raised', 3),
					rect(left + 5, designResult + 5, 46, 5, 'bar strong', 1),
					rect(left + 5, designResult + 13, 20, 10, 'bar faint', 1),
					rect(left + 28, designResult + 13, 23, 10, 'bar faint', 1),
				),
				...[110, 80, 96].map((width, index) => g(builder.type(design.at + 1.0 + index * 0.2), bar(left + 64, designResult + 3 + index * 8, width))),

				// The team, on Slack
				g(builder.fadeIn(team.at), textRequest(right, team.request, right - left, localize('copilotPowerUser.connectors.teamPrompt', "Tell the team in #checkout that it's ready for review"), 2)),
				g(builder.fadeIn(team.at + 0.5), pill(left, team.request + twoLines + 6, 150, connectors[2].name, { icon: connectors[2].icon })),
				g(builder.fadeIn(team.at + 0.9), pill(left, team.request + twoLines + 26, right - left, localize('copilotPowerUser.connectors.posted', "Posted in #checkout"), { icon: 'passFilled', classes: 'added' })),
			),
		),
	);

	return builder.build();
}
