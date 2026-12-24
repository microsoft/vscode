/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../../../nls.js';
import { agentsWindow, circle, CONTENT_TOP, FIRST_SESSION_ROW, g, icon, IllustrationBuilder, line, MAIN, newSessionButton, outline, pill, rect, SESSION_ROW_HEIGHT, sessionRow, sessionSelection, sessionStatus, SESSIONS, textBlock, typing, ILevelUpIllustration } from './illustrationKit.js';

/**
 * The user creates an automation that summarizes yesterday's emails every morning at 9:00. Time
 * passes, and each morning a new session starts and does the work on its own.
 */
export default function automationsIllustration(): ILevelUpIllustration {
	const builder = new IllustrationBuilder(10);
	const schedule = localize('copilotPowerUser.automations.schedule', "Every day at 9:00");
	const name = localize('copilotPowerUser.automations.name', "Summarize yesterday's emails");
	const prompt = localize('copilotPowerUser.automations.prompt', "Summarize the emails I got yesterday. Start with the ones that need an answer from me, and list the rest in one line each.");
	const card = { x: MAIN.x + 22, y: CONTENT_TOP + 12, width: MAIN.width - 44 };
	const created = 2.2;
	const clock = { x: MAIN.x + MAIN.width / 2, y: CONTENT_TOP + 140, r: 44 };
	const clockStart = 2.6;
	const runs = [3.1, 5.1, 7.1];
	const automationsRow = FIRST_SESSION_ROW;

	builder.add(
		agentsWindow(localize('copilotPowerUser.agentsWindowTitle', "Agents")),
		newSessionButton(),
		sessionSelection(automationsRow),
		icon('watch', SESSIONS.x + 11, automationsRow + 7.5, 10, 'glyph muted'),
		pill(SESSIONS.x + 26, automationsRow + 5, SESSIONS.width - 34, localize('copilotPowerUser.automations.entry', "Automations"), { classes: 'menu-item', height: 14 }),

		// Every run is a new session
		...runs.map((at, index) => {
			const y = FIRST_SESSION_ROW + (index + 1) * SESSION_ROW_HEIGHT;
			return g(builder.fadeIn(at), sessionRow(y, 70, 40), icon('watch', SESSIONS.x + SESSIONS.width - 20, y + 9, 9, 'glyph muted'), sessionStatus(builder, y, { start: at, done: at + 1.3 }));
		}),

		// Creating the automation
		g(builder.fadeOut(created + 0.2, 0.3),
			outline(card.x, card.y, card.width, 168, 'raised', 6),
			icon('watch', card.x + 10, card.y + 10, 12),
			textBlock(card.x + 28, card.y + 10, card.width - 40, name, 1, 'strong'),
			typing(builder, 0.3, 0.5, card.x + 27, card.y + 9, card.width - 38, 13, 'widget'),
			g(builder.fadeIn(0.8, 0), pill(card.x + 10, card.y + 32, 200, schedule, { icon: 'calendar' })),
			outline(card.x + 10, card.y + 56, card.width - 20, 72, 'frame', 4),
			textBlock(card.x + 18, card.y + 63, card.width - 36, prompt, 4),
			...[0, 1, 2, 3].map(line => typing(builder, 1.0 + line * 0.25, 0.25, card.x + 16, card.y + 62 + line * 11, card.width - 32, 12, 'widget')),
			g(builder.press(created - 0.2), pill(card.x + card.width - 110, card.y + 140, 100, localize('copilotPowerUser.automations.create', "Create"), { classes: 'accent', align: 'end' })),
		),
		builder.pointer([[1.4, MAIN.x + 150, 260], [created - 0.2, card.x + card.width - 26, card.y + 148]], created + 0.3),

		// The automation, and time passing
		g(builder.fadeIn(created + 0.3),
			outline(card.x, card.y, card.width, 44, 'raised', 6),
			icon('watch', card.x + 10, card.y + 16, 12),
			textBlock(card.x + 28, card.y + 8, card.width - 72, name, 1, 'strong'),
			pill(card.x + 28, card.y + 22, card.width - 72, schedule, { icon: 'calendar', classes: 'plain', height: 13 }),
			rect(card.x + card.width - 32, card.y + 17, 20, 10, 'accent-fill', 5),
			circle(card.x + card.width - 17, card.y + 22, 3.5, 'knob'),

			circle(clock.x, clock.y, clock.r, 'clock-face'),
			...Array.from({ length: 12 }, (_, hour) => {
				const angle = hour * Math.PI / 6;
				const outer = clock.r - 4;
				const inner = clock.r - (hour % 3 === 0 ? 10 : 7);
				return line(clock.x + Math.sin(angle) * inner, clock.y - Math.cos(angle) * inner, clock.x + Math.sin(angle) * outer, clock.y - Math.cos(angle) * outer, 'clock-tick');
			}),
			g(builder.animate([
				{ at: clockStart, style: 'transform: rotate(180deg)' },
				{ at: runs[2], style: `transform: rotate(${180 + (runs[2] - clockStart) * 180}deg)` },
			], 'center', 'linear'), circle(clock.x, clock.y, clock.r, 'clock-hand-box'), line(clock.x, clock.y, clock.x, clock.y - clock.r * 0.5, 'clock-hand hour')),
			g(builder.spin(clockStart, runs[2], 2), circle(clock.x, clock.y, clock.r, 'clock-hand-box'), line(clock.x, clock.y, clock.x, clock.y - clock.r * 0.75, 'clock-hand')),
			circle(clock.x, clock.y, 2.5, 'knob strong'),
		),
	);

	return builder.build();
}
