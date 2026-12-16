/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../../../nls.js';
import { agentsWindow, bar, bars, composer, CONTENT_TOP, FIRST_SESSION_ROW, g, icon, IFrame, IllustrationBuilder, MAIN, menu, newSessionButton, outline, pill, pills, progressRing, SESSION_ROW_HEIGHT, sessionSelection, sessionStatusCenter, SESSIONS, textBlock, textRequest, typing, ILevelUpIllustration, WINDOW_BOTTOM } from './illustrationKit.js';

const DURATION = 17;

type Window = readonly [from: number, to: number];

interface ITask {
	readonly prompt: string;
	/** When the task is typed in the new session view. */
	readonly typeAt: number;
	readonly sentAt: number;
	/** When the main area shows the session. */
	readonly shown: readonly Window[];
	/** When the agent works on the task. */
	readonly working: readonly Window[];
	/** When the session shows its Merge button. */
	readonly mergeable: readonly Window[];
	readonly mergedAt: number;
}

/**
 * In the Agents window, the user sends a task from the new session view in a new worktree, then
 * goes back to the new session view and sends the next one, and the one after that, without
 * waiting. While the others work, the user asks the first session for a change, and merges each
 * session as soon as it's done.
 */
export default function worktreesIllustration(): ILevelUpIllustration {
	const builder = new IllustrationBuilder(DURATION);
	const branch = localize('copilotPowerUser.worktrees.branch', "Branch");
	const worktree = localize('copilotPowerUser.worktrees.newWorktree', "New Worktree");
	const merge = localize('copilotPowerUser.worktrees.merge', "Merge");
	const merged = localize('copilotPowerUser.worktrees.merged', "Merged");
	const followUp = localize('copilotPowerUser.worktrees.followUp', "Use the ISO date format instead");
	const tasks: readonly ITask[] = [
		{ prompt: localize('copilotPowerUser.worktrees.task1', "Fix the date format on invoices"), typeAt: 0.5, sentAt: 2.75, shown: [[2.9, 4.2], [8.9, 12.9]], working: [[2.9, 8.2], [10.3, 11.3]], mergeable: [[8.9, 10.2], [11.4, 12.0]], mergedAt: 12.0 },
		{ prompt: localize('copilotPowerUser.worktrees.task2', "Add dark mode to the settings page"), typeAt: 4.4, sentAt: 5.55, shown: [[5.8, 6.6], [12.9, 14.5]], working: [[5.8, 12.6]], mergeable: [[12.9, 13.7]], mergedAt: 13.7 },
		{ prompt: localize('copilotPowerUser.worktrees.task3', "Update the README for the new API"), typeAt: 6.8, sentAt: 7.75, shown: [[8.0, 8.9], [14.5, DURATION]], working: [[8.0, 14.2]], mergeable: [[14.6, 15.25]], mergedAt: 15.25 },
	];
	const newSessionShown: readonly Window[] = [[0, 2.9], [4.2, 5.8], [6.6, 8.0]];
	const picked = 2.35;

	// The new session view
	const input = { x: MAIN.x + 22, y: CONTENT_TOP + 60, width: MAIN.width - 44, height: 44 };
	const pickerY = input.y + input.height + 8;
	const isolationX = input.x + 92;
	const send = { x: input.x + input.width - 18, y: input.y + input.height - 16 };

	// A session
	const right = MAIN.x + MAIN.width - 16;
	const left = MAIN.x + 16;
	const requestY = CONTENT_TOP + 30;
	const followUpY = requestY + 62;
	const composerY = WINDOW_BOTTOM - 38;
	const mergeButton = { x: right - 84, y: composerY - 30, width: 84 };
	const row = (index: number) => FIRST_SESSION_ROW + index * SESSION_ROW_HEIGHT;

	const visibleDuring = (windows: readonly Window[]) => builder.animate(windows.flatMap(([from, to]): IFrame[] => [
		...(from <= 0 ? [{ at: 0, style: 'opacity: 1' }] : [{ at: from, style: 'opacity: 0' }, { at: from + 0.15, style: 'opacity: 1' }]),
		...(to < DURATION ? [{ at: to, style: 'opacity: 1' }, { at: to + 0.15, style: 'opacity: 0' }] : []),
	]));
	const pressSend = (at: number, x: number, y: number) => g(builder.showBetween(at - 0.25, at + 0.15, 0.1), g(builder.press(at - 0.2), icon('send', x, y, 10, 'glyph accent')));

	const status = (index: number, task: ITask) => {
		const center = sessionStatusCenter(row(index));
		const done = task.working.map(([, to], run) => [to, task.working[run + 1]?.[0] ?? task.mergedAt] as const);
		return task.working.map(([from, to]) => g(builder.showBetween(from, to, 0.15), g(builder.spin(from, to), progressRing(center.x, center.y, 4)))).join('')
			+ done.map(([from, to]) => g(builder.showBetween(from, to, 0.15), icon('check', center.x - 5, center.y - 5, 10, 'glyph added'))).join('')
			+ g(builder.fadeIn(task.mergedAt, 0, 0.2), icon('gitMerge', center.x - 5, center.y - 5, 10, 'glyph added'));
	};

	const session = (task: ITask, responses: readonly number[], extra: readonly string[] = []) => g(visibleDuring(task.shown),
		pills(left, CONTENT_TOP + 8, MAIN.width - 32, [{ label: 'my-app', icon: 'folder', classes: 'plain' }, { label: worktree, icon: 'worktree', classes: 'plain' }]),
		textRequest(right, requestY, right - left - 40, task.prompt),
		...responses.map((width, index) => g(builder.type(task.working[0][0] + 0.3 + index * 0.25), bars(left, requestY + 26 + index * 8, [width]))),
		composer(left, MAIN.width - 32),
		...extra,
		...task.mergeable.map(([from, to]) => g(builder.showBetween(from, to, 0.15), g(builder.press(to - 0.15), pill(mergeButton.x, mergeButton.y, mergeButton.width, merge, { icon: 'gitMerge', classes: 'accent', align: 'end' })))),
		g(builder.fadeIn(task.mergedAt, 0, 0.2), pill(mergeButton.x, mergeButton.y, mergeButton.width, merged, { icon: 'gitMerge', classes: 'added', align: 'end' })),
	);

	builder.add(
		agentsWindow(localize('copilotPowerUser.agentsWindowTitle', "Agents")),
		g(builder.press(4.05), g(builder.press(6.45), newSessionButton())),

		// Every task becomes a session, in its own worktree
		...tasks.map((task, index) => g(builder.fadeIn(task.shown[0][0]),
			g(visibleDuring(task.shown), sessionSelection(row(index))),
			textBlock(SESSIONS.x + 28, row(index) + 3, SESSIONS.width - 36, task.prompt),
			icon('worktree', SESSIONS.x + 28, row(index) + 15, 8, 'glyph muted'),
			bar(SESSIONS.x + 40, row(index) + 18, 44, 'bar faint'),
			status(index, task),
		)),

		// The new session view, where every task starts
		g(visibleDuring(newSessionShown),
			outline(input.x, input.y, input.width, input.height, 'raised', 6),
			icon('send', send.x, send.y, 10, 'glyph muted'),
			pill(input.x, pickerY, 88, 'my-app', { icon: 'folder' }),
			g(builder.fadeOut(picked, 0.1), pill(isolationX, pickerY, 120, branch, { icon: 'gitBranch' })),
			g(builder.fadeIn(picked, 0, 0.1), pill(isolationX, pickerY, 120, worktree, { icon: 'worktree', classes: 'selected' })),
		),
		...tasks.map(task => g(builder.showBetween(task.typeAt - 0.1, task.sentAt, 0.1),
			textBlock(input.x + 10, input.y + 9, input.width - 40, task.prompt),
			typing(builder, task.typeAt, 0.9, input.x + 8, input.y + 8, input.width - 36, 13, 'widget'),
		)),
		...tasks.map(task => pressSend(task.sentAt, send.x, send.y)),
		menu(builder, isolationX, pickerY + 18, 120, [branch, worktree], [{ from: 1.85, to: picked, highlight: 1, highlightAt: 2.1 }]),

		// The sessions, while they work and when they're ready
		session(tasks[0], [190, 150, 170], [
			// A follow-up in the session's chat, before merging it
			g(builder.showBetween(9.15, 10.15, 0.1),
				textBlock(left + 10, composerY + 9, MAIN.width - 72, followUp),
				typing(builder, 9.25, 0.8, left + 8, composerY + 8, MAIN.width - 68, 13, 'widget'),
			),
			pressSend(10.15, right - 16, composerY + 15),
			g(builder.fadeIn(10.3), textRequest(right, followUpY, right - left - 40, followUp)),
			g(builder.type(10.6), bars(left, followUpY + 26, [170])),
			g(builder.type(10.9), bars(left, followUpY + 34, [110])),
		]),
		session(tasks[1], [180, 160, 120]),
		session(tasks[2], [150, 176]),

		builder.pointer([
			[1.4, 360, 230],
			[1.75, isolationX + 40, pickerY + 8],
			[2.1, isolationX + 50, pickerY + 45],
			[2.6, send.x + 5, send.y + 5],
			[3.8, SESSIONS.x + 69, CONTENT_TOP + 14],
			[4.1, SESSIONS.x + 69, CONTENT_TOP + 14],
			[5.3, send.x + 5, send.y + 5],
			[6.2, SESSIONS.x + 69, CONTENT_TOP + 14],
			[6.5, SESSIONS.x + 69, CONTENT_TOP + 14],
			[7.5, send.x + 5, send.y + 5],
			[8.55, SESSIONS.x + 70, row(0) + 13],
			[8.85, SESSIONS.x + 70, row(0) + 13],
			[9.1, left + 120, composerY + 15],
			[9.9, right - 11, composerY + 19],
			[10.3, right - 11, composerY + 19],
			[11.6, mergeButton.x + 50, mergeButton.y + 8],
			[12.0, mergeButton.x + 50, mergeButton.y + 8],
			[12.6, SESSIONS.x + 70, row(1) + 13],
			[12.95, SESSIONS.x + 70, row(1) + 13],
			[13.35, mergeButton.x + 50, mergeButton.y + 8],
			[13.7, mergeButton.x + 50, mergeButton.y + 8],
			[14.2, SESSIONS.x + 70, row(2) + 13],
			[14.55, SESSIONS.x + 70, row(2) + 13],
			[14.95, mergeButton.x + 50, mergeButton.y + 8],
			[15.4, mergeButton.x + 50, mergeButton.y + 8],
		], 15.5),
	);

	return builder.build();
}
