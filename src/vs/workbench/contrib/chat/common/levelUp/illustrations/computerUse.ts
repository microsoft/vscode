/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../../../nls.js';
import { bar, bars, CHAT, circle, codeLine, composer, CONTENT_TOP, EDITOR, EDITOR_TOP, editorWindow, g, icon, IllustrationBuilder, ILevelUpIllustration, outline, pill, pills, pointer, rect, textBlock, textRequest } from './illustrationKit.js';

/**
 * The user asks the agent to check that signing in works in the app it builds. The agent asks to
 * turn on Computer Use, and the user turns it on. A phone simulator opens, and the agent uses it
 * like a person: it takes a screenshot, fills in the sign-in form, signs in, and takes another
 * screenshot to confirm that it worked.
 */
export default function computerUseIllustration(): ILevelUpIllustration {
	const builder = new IllustrationBuilder(11);
	const right = CHAT.x + CHAT.width - 8;
	const left = CHAT.x + 8;
	const row = (index: number) => EDITOR_TOP + index * 12;

	// The simulator, over the editor
	const phone = { x: EDITOR.x + (EDITOR.width - 96) / 2, y: CONTENT_TOP + 18, width: 96, height: 188 };
	const screen = { x: phone.x + 5, y: phone.y + 14, width: phone.width - 10, height: phone.height - 28 };
	const field = (index: number) => ({ x: screen.x + 10, y: screen.y + 48 + index * 30, width: screen.width - 20, height: 14 });
	const button = { x: screen.x + 10, y: screen.y + 112, width: screen.width - 20, height: 16 };
	const center = (target: { x: number; y: number; width: number; height: number }) => [target.x + target.width * 0.6, target.y + target.height / 2] as const;

	const card = { x: left, y: 136, width: right - left, height: 50 };
	const turnOn = 2.3;
	const launched = 2.9;
	const screenshots = [3.4, 7.2];
	const signIn = 6.25;
	const signedIn = 6.7;
	const reported = 7.6;

	const ring = (target: { x: number; y: number; width: number; height: number }, from: number, to: number) =>
		g(builder.showBetween(from, to, 0.15), outline(target.x - 2, target.y - 2, target.width + 4, target.height + 4, 'focus-ring', 5));
	const typed = (index: number, at: number) => g(builder.type(at, 0.35), bar(field(index).x + 5, field(index).y + 5, index === 0 ? 46 : 30, 'bar strong'));
	const agentPointer = (positions: readonly (readonly [number, number, number])[], hideAt: number) =>
		g(builder.showBetween(positions[0][0], hideAt), g(builder.move(positions), pointer(), icon('sparkle', 8, 10, 8, 'glyph accent')));

	builder.add(
		editorWindow('SignInScreen.tsx'),
		composer(),

		// The code of the app, behind the simulator
		g(builder.fadeTo(launched, 0.45),
			codeLine(row(0), 0, 110),
			codeLine(row(1), 1, 150),
			codeLine(row(2), 2, 96),
			codeLine(row(3), 2, 130),
			codeLine(row(4), 1, 60),
			codeLine(row(5), 1, 140),
			codeLine(row(6), 2, 104),
			codeLine(row(7), 1, 40),
			codeLine(row(8), 0, 20),
		),

		// The simulator opens
		g(builder.fadeIn(launched, 8, 0.4),
			rect(phone.x, phone.y, phone.width, phone.height, 'raised', 14),
			bar(phone.x + phone.width / 2 - 10, phone.y + 6, 20, 'bar faint', 3),
			rect(screen.x, screen.y, screen.width, screen.height, 'canvas', 4),
			bar(phone.x + phone.width / 2 - 14, phone.y + phone.height - 9, 28, 'bar faint', 2.5),
		),

		// The sign-in form, until the agent signs in
		g(builder.fadeIn(launched + 0.2, 0, 0.3),
			g(builder.fadeOut(signedIn - 0.1, 0.2),
				bar(screen.x + 10, screen.y + 18, 44, 'bar strong', 6),
				...[0, 1].map(index => bar(field(index).x, field(index).y - 7, index === 0 ? 26 : 38, 'bar faint')
					+ outline(field(index).x, field(index).y, field(index).width, field(index).height, 'raised', 3)),
				g(builder.press(signIn), rect(button.x, button.y, button.width, button.height, 'accent-fill', 4), bar(button.x + 19, button.y + 6, 28, 'bar on-accent')),
			),
		),
		ring(field(0), 4.2, 4.8),
		ring(field(1), 5.2, 5.8),
		g(builder.fadeOut(signedIn - 0.1, 0.2), typed(0, 4.3), typed(1, 5.3)),

		// Signed in
		g(builder.fadeIn(signedIn, 0, 0.3),
			circle(screen.x + screen.width / 2, screen.y + 30, 11, 'bar strong'),
			bar(screen.x + screen.width / 2 - 20, screen.y + 48, 40, 'bar strong'),
			...[52, 40, 46].map((width, index) => outline(screen.x + 8, screen.y + 64 + index * 26, screen.width - 16, 20, 'raised', 3) + bar(screen.x + 14, screen.y + 72 + index * 26, width)),
		),

		// The agent takes screenshots to see the app
		...screenshots.map(at => g(builder.showBetween(at, at + 0.25, 0.1), outline(screen.x - 2, screen.y - 2, screen.width + 4, screen.height + 4, 'accent-stroke', 6))),

		// The agent uses the app with its own pointer
		agentPointer([
			[3.8, screen.x + screen.width + 30, screen.y + 40],
			[4.2, ...center(field(0))],
			[4.9, ...center(field(0))],
			[5.2, ...center(field(1))],
			[5.9, ...center(field(1))],
			[6.2, ...center(button)],
			[6.9, ...center(button)],
		], 7.0),

		// The conversation
		g(builder.fadeIn(0.2), textRequest(right, 76, right - left, localize('copilotPowerUser.computerUse.request', "Run the app in the simulator, and check that signing in works"), 2)),
		g(builder.type(0.7), bars(left, 114, [150])),
		g(builder.type(0.9), bars(left, 122, [96])),

		// The agent asks to turn on Computer Use
		g(builder.fadeOut(turnOn + 0.3, 0.2),
			g(builder.fadeIn(1.3),
				outline(card.x, card.y, card.width, card.height, 'raised', 4),
				textBlock(card.x + 10, card.y + 8, card.width - 20, localize('copilotPowerUser.computerUse.question', "Turn on Computer Use?"), 1, 'strong'),
				pills(card.x + 10, card.y + 27, card.width - 20, [
					{ label: localize('copilotPowerUser.computerUse.turnOn', "Turn On"), classes: `accent ${builder.press(turnOn)}` },
					{ label: localize('copilotPowerUser.computerUse.notNow', "Not Now") },
				]),
			),
		),
		builder.pointer([[1.7, 330, 250], [turnOn, card.x + 28, card.y + 35]], turnOn + 0.4),

		g(builder.fadeIn(turnOn + 0.5), pill(left, 136, right - left, localize('copilotPowerUser.computerUse.using', "Using Simulator"), { icon: 'deviceMobile' })),
		g(builder.fadeIn(screenshots[0] + 0.1), pill(left, 156, right - left, localize('copilotPowerUser.computerUse.screenshot', "Took a screenshot"), { icon: 'deviceCamera' })),

		// The agent reports, with its screenshot
		g(builder.fadeIn(reported, 0, 0.3),
			outline(left, 180, 30, 52, 'raised', 4),
			circle(left + 15, 192, 5, 'bar strong'),
			bar(left + 7, 201, 16, 'bar faint', 3),
			...[0, 1, 2].map(index => rect(left + 5, 208 + index * 7, 20, 5, 'bar faint', 1)),
		),
		g(builder.type(reported + 0.2), bar(left + 40, 186, 120)),
		g(builder.type(reported + 0.4), bar(left + 40, 194, 90)),
		g(builder.type(reported + 0.6), bar(left + 40, 202, 104)),
		g(builder.fadeIn(reported + 1.0), pill(left, 240, right - left, localize('copilotPowerUser.computerUse.works', "Signing in works"), { icon: 'passFilled', classes: 'added' })),
	);

	return builder.build();
}
