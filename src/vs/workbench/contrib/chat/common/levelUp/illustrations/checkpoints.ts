/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../../../nls.js';
import { bars, CHAT, codeLine, composer, EDITOR_TOP, editorWindow, g, icon, IllustrationBuilder, line, pill, request, ILevelUpIllustration } from './illustrationKit.js';

/**
 * Two requests change a file. Restoring the checkpoint before the second one reverts its changes,
 * removes that part of the conversation and puts its prompt back in the input. The user sends a new
 * prompt instead, and the new request makes different changes.
 */
export default function checkpointsIllustration(): ILevelUpIllustration {
	const builder = new IllustrationBuilder(13.5);
	const right = CHAT.x + CHAT.width - 8;
	const left = CHAT.x + 8;
	const row = (index: number) => EDITOR_TOP + index * 12;
	const restoreAt = 6.2;
	const sendAt = 9.2;

	builder.add(
		editorWindow('app.ts'),
		composer(),
		codeLine(row(0), 0, 100),
		codeLine(row(1), 1, 130),
		codeLine(row(2), 1, 90),
		codeLine(row(3), 2, 120),
		codeLine(row(4), 1, 60),
		codeLine(row(5), 0, 24),

		// The first request and its edits
		g(builder.fadeIn(0.3), request(right, 78, [120, 76])),
		g(builder.type(1.0), bars(left, 110, [150])),
		g(builder.type(1.3), bars(left, 118, [110])),
		g(builder.fadeIn(1.4, 0), codeLine(row(6), 0, 110, 'added')),
		g(builder.fadeIn(1.7, 0), codeLine(row(7), 1, 84, 'added')),

		// The second request, which restoring the checkpoint before it removes
		g(builder.fadeOut(restoreAt),
			g(builder.fadeIn(2.6), request(right, 150, [104, 64])),
			g(builder.type(3.3), bars(left, 182, [160])),
			g(builder.type(3.6), bars(left, 190, [136])),
			g(builder.type(3.9), bars(left, 198, [90])),
		),
		g(builder.showBetween(3.6, restoreAt), codeLine(row(3), 2, 120, 'removed')),
		g(builder.showBetween(3.8, restoreAt), codeLine(row(8), 1, 140, 'added')),
		g(builder.showBetween(4.0, restoreAt), codeLine(row(9), 2, 96, 'added')),
		g(builder.showBetween(4.2, restoreAt), codeLine(row(10), 1, 112, 'added')),

		// The checkpoint between the two requests
		g(builder.showBetween(5.2, sendAt), line(left, 141.5, right, 141.5, 'dashed')),
		g(builder.showBetween(5.2, restoreAt, 0.2),
			g(builder.press(5.95), pill(left, 134, right - left, localize('copilotPowerUser.checkpoints.restore', "Restore Checkpoint"), { icon: 'discard', classes: 'accent', align: 'center' })),
		),
		g(builder.showBetween(restoreAt + 0.2, sendAt, 0.2),
			pill(left, 134, right - left, localize('copilotPowerUser.checkpoints.restored', "Checkpoint Restored"), { classes: 'muted', align: 'center' }),
		),

		// The prompt of the restored request is back in the input; the user replaces it and sends it
		g(builder.showBetween(restoreAt + 0.2, 7.6, 0.2), bars(left + 8, 278, [104, 64], 'bar strong')),
		g(builder.fadeOut(sendAt, 0.15),
			g(builder.type(7.9, 0.6), bars(left + 8, 278, [128], 'bar strong')),
			g(builder.type(8.5, 0.35), bars(left + 8, 286, [52], 'bar strong')),
		),
		g(builder.showBetween(8.95, sendAt + 0.1, 0.1), g(builder.press(9.0), icon('send', CHAT.x + CHAT.width - 24, 285, 10, 'glyph accent'))),

		// The new request takes the place of the removed one, and makes different changes
		g(builder.fadeIn(sendAt + 0.3), request(right, 150, [128, 52])),
		g(builder.type(sendAt + 0.9), bars(left, 182, [150])),
		g(builder.type(sendAt + 1.2), bars(left, 190, [118])),
		g(builder.fadeIn(sendAt + 1.1, 0), codeLine(row(1), 1, 130, 'removed')),
		g(builder.fadeIn(sendAt + 1.3, 0), codeLine(row(8), 0, 64, 'added')),
		g(builder.fadeIn(sendAt + 1.5, 0), codeLine(row(9), 1, 150, 'added')),

		builder.pointer([
			[4.6, 430, 250],
			[5.6, 372, 144],
			[6.6, 372, 144],
			[7.3, 345, 292],
			[8.6, 345, 292],
			[8.95, 449, 290],
			[sendAt + 0.3, 449, 290],
		], sendAt + 0.3),
	);

	return builder.build();
}
