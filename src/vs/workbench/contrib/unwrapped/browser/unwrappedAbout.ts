/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as DOM from '../../../../base/browser/dom.js';
import { localize } from '../../../../nls.js';

/**
 * Explains where the recap's data comes from and how each number is calculated. Collapsible, it is a disclosure under
 * the story; otherwise it is a heading and its sections, for a sheet of its own.
 */
export function renderUnwrappedAbout(container: HTMLElement, collapsible = true): HTMLElement {
	const about = DOM.append(container, DOM.$(collapsible ? 'details.unwrapped-about' : 'div.unwrapped-about'));
	DOM.append(about, DOM.$(collapsible ? 'summary' : 'h2')).textContent = localize('unwrapped.about.title', "How your recap is calculated");
	DOM.append(about, DOM.$('h3')).textContent = localize('unwrapped.about.privacy.heading', "Your data");
	const privacy = DOM.append(about, DOM.$('ul'));
	for (const line of [
		localize('unwrapped.about.privacy.local', "Your recap is calculated on this device from history VS Code already keeps. Nothing is uploaded to build it, and it is cached only in your profile."),
		localize('unwrapped.about.privacy.github', "GitHub stats use public activity only: pull requests and issues in public repositories, found with GitHub search. Private repositories are never counted. They are skipped when you are signed out or offline."),
		localize('unwrapped.about.privacy.content', "Prompts, responses, file contents, file paths, and commit messages are never stored in or shown by the recap. Projects are shown by repository or folder name only."),
		localize('unwrapped.about.privacy.export', "The summary image and text show totals, your top language and your coding personality. They leave out prompts, paths, account details, session titles, and the names of projects, models, skills, and MCP servers."),
		localize('unwrapped.about.privacy.pageExport', "An image of a single page shows exactly what that page shows, which can include the names of projects, models, skills, and MCP servers."),
		localize('unwrapped.about.privacy.avatars', "The notes from the VS Code team beside each page load their authors' profile pictures from GitHub. Nothing about you is sent."),
	]) {
		DOM.append(privacy, DOM.$('li')).textContent = line;
	}
	DOM.append(about, DOM.$('h3')).textContent = localize('unwrapped.about.method.heading', "How the numbers are calculated");
	const method = DOM.append(about, DOM.$('dl'));
	for (const [term, detail] of [
		[localize('unwrapped.about.method.period.term', "Time period"), localize('unwrapped.about.method.period', "Activity from January 1, 2026 until now, in your local time zone. Undated records are left out, and a turn seen twice is counted once.")],
		[localize('unwrapped.about.method.bits.term', "Your year in bits"), localize('unwrapped.about.method.bits', "One row per month and one character per day: a 1 for each day with at least one chat turn and a 0 for each day without. Brighter 1s are busier days, and gold marks your longest streak. Dots are days still ahead.")],
		[localize('unwrapped.about.method.chats.term', "Chats included"), localize('unwrapped.about.method.chats', "Both local editor chats and Copilot sessions are counted, including Copilot CLI, Copilot app, and other local agent harness sessions saved on this device. Deleted chats, chats from other devices, and cloud-only sessions are not included.")],
		[localize('unwrapped.about.method.sessions.term', "Turns, sessions, and active days"), localize('unwrapped.about.method.sessions', "A turn is one request and its response. Sessions are counted if they had a turn this year. Active days are calendar days with at least one turn; your streak is the most consecutive active days.")],
		[localize('unwrapped.about.method.tokens.term', "Tokens"), localize('unwrapped.about.method.tokens', "The total is recorded input plus output tokens, from turns that recorded complete token usage. Cache-read tokens are shown separately and are not added to the total.")],
		[localize('unwrapped.about.method.time.term', "Busiest times and parallel sessions"), localize('unwrapped.about.method.time', "Turns are grouped by the hour and weekday they started. Peak parallel sessions is the most sessions whose completed turns overlapped in time. Longest turn is the longest recorded duration of a completed turn.")],
		[localize('unwrapped.about.method.rankings.term', "Harnesses, models, skills, and MCP servers"), localize('unwrapped.about.method.rankings', "Ranked by the number of turns that used them. A skill counts once per turn. Projects are ranked by number of sessions.")],
		[localize('unwrapped.about.method.editor.term', "Editor and languages"), localize('unwrapped.about.method.editor', "From Local History save times: saves, distinct files saved, active days, and your busiest day. Languages are ranked by distinct files saved.")],
		[localize('unwrapped.about.method.extensions.term', "Extensions"), localize('unwrapped.about.method.extensions', "While a VS Code window is focused, usage is sampled once a minute. Extensions are ranked by the number of days they were active.")],
		[localize('unwrapped.about.method.commits.term', "Commits and lines"), localize('unwrapped.about.method.commits', "Commits by your configured Git author in local repositories, counted once even if they appear in several clones or worktrees. Only commit times and line counts are used. The pile of plus and minus signs is in proportion to the lines you added and removed.")],
		[localize('unwrapped.about.method.github.term', "GitHub"), localize('unwrapped.about.method.github', "Totals are GitHub search result counts for public pull requests you opened and merged, public pull requests opened this year that you reviewed, and public issues you opened. Reviews submitted in another year are included. Top repositories come from up to 100 of your public pull requests.")],
		[localize('unwrapped.about.method.next.term', "Ideas for next year"), localize('unwrapped.about.method.next', "Picked on this device from what your recap shows, such as AI features you haven't tried yet and your top language. Each idea opens documentation or a Marketplace search.")],
		[localize('unwrapped.about.method.texture.term', "The 0s and 1s"), localize('unwrapped.about.method.texture', "Where the bits are only texture, they spell HAPPY CODING! in binary.")],
	]) {
		DOM.append(method, DOM.$('dt')).textContent = term;
		DOM.append(method, DOM.$('dd')).textContent = detail;
	}
	return about;
}
