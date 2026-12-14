/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';

/** A note from someone on the VS Code team, shown on its own page in the story. */
export interface IUnwrappedQuote {
	readonly id: string;
	readonly text: string;
	readonly name: string;
	/** Their job title. */
	readonly role: string;
	/** Their GitHub handle, without the @. */
	readonly handle: string;
	/**
	 * The chapters the quote fits, by chapter ID. A quote with `thanks` can close the story, so keep those free of
	 * anything that assumes AI use.
	 */
	readonly topics: readonly string[];
}

/**
 * Sample quotes with made-up people, to hold the place until the team sends real ones. Each recap shows a few at
 * random, so the pool can grow without the story getting longer.
 */
export function unwrappedQuotes(): readonly IUnwrappedQuote[] {
	const pm = localize('unwrapped.quote.role.pm', "Product Manager, VS Code");
	const engineer = localize('unwrapped.quote.role.engineer', "Software Engineer, VS Code");
	const designer = localize('unwrapped.quote.role.designer', "Designer, VS Code");
	const manager = localize('unwrapped.quote.role.manager', "Engineering Manager, VS Code");
	return [
		{
			id: 'sample-tokens', topics: ['tokens'],
			text: localize('unwrapped.quote.tokens', "Every token is a question someone cared enough to ask. Thank you for asking so many good ones."),
			name: 'Sample Person A', role: pm, handle: 'sample-handle-a',
		},
		{
			id: 'sample-rhythm', topics: ['rhythm', 'editorRhythm'],
			text: localize('unwrapped.quote.rhythm', "Late nights, early mornings, whatever your rhythm, we built the editor to keep up with it."),
			name: 'Sample Person B', role: engineer, handle: 'sample-handle-b',
		},
		{
			id: 'sample-longest', topics: ['longest'],
			text: localize('unwrapped.quote.longest', "Long turns mean big problems. We love seeing what you hand off to the agent."),
			name: 'Sample Person C', role: engineer, handle: 'sample-handle-c',
		},
		{
			id: 'sample-models', topics: ['models'],
			text: localize('unwrapped.quote.models', "Picking the right model for the job is a skill. You clearly have it."),
			name: 'Sample Person D', role: pm, handle: 'sample-handle-d',
		},
		{
			id: 'sample-toolkit', topics: ['toolkit'],
			text: localize('unwrapped.quote.toolkit', "Skills and MCP servers are how you teach VS Code your way of working. Keep building your toolkit."),
			name: 'Sample Person E', role: engineer, handle: 'sample-handle-e',
		},
		{
			id: 'sample-languages', topics: ['languages', 'extensions'],
			text: localize('unwrapped.quote.languages', "Whatever language you write, someone on the team or in the community made it feel at home."),
			name: 'Sample Person F', role: designer, handle: 'sample-handle-f',
		},
		{
			id: 'sample-commits', topics: ['commits', 'github'],
			text: localize('unwrapped.quote.commits', "Every commit is a small promise kept. Here's to all the ones you shipped this year."),
			name: 'Sample Person G', role: engineer, handle: 'sample-handle-g',
		},
		{
			id: 'sample-editor', topics: ['editor', 'projects'],
			text: localize('unwrapped.quote.editor', "We see the editor as your workshop. Thanks for making it yours."),
			name: 'Sample Person H', role: manager, handle: 'sample-handle-h',
		},
		{
			id: 'sample-thanks-1', topics: ['thanks'],
			text: localize('unwrapped.quote.thanks1', "Every feature we shipped this year started with feedback from someone like you. Thank you."),
			name: 'Sample Person I', role: pm, handle: 'sample-handle-i',
		},
		{
			id: 'sample-thanks-2', topics: ['thanks'],
			text: localize('unwrapped.quote.thanks2', "We read every issue you file. Keep them coming, they shape what we build next."),
			name: 'Sample Person J', role: engineer, handle: 'sample-handle-j',
		},
		{
			id: 'sample-thanks-3', topics: ['thanks', 'year'],
			text: localize('unwrapped.quote.thanks3', "Showing up is the hardest part. You did it all year, and we're glad you did it with us."),
			name: 'Sample Person K', role: designer, handle: 'sample-handle-k',
		},
	];
}

/** Where a quote goes in the story: after a chapter, or as the closing note before the ideas for next year. */
export interface IUnwrappedQuotePlacement {
	readonly quote: IUnwrappedQuote;
	/** The chapter the quote follows, or undefined for the closing note. */
	readonly after?: string;
}

function pick<T>(items: readonly T[], random: () => number): T | undefined {
	return items.length ? items[Math.min(items.length - 1, Math.floor(random() * items.length))] : undefined;
}

/**
 * Chooses the quotes for one recap: one that fits a chapter the story tells, right after that chapter, and a closing
 * note of thanks. Quotes are never repeated, and each choice is random among the quotes that fit.
 */
export function unwrappedPickQuotes(chapterIds: readonly string[], quotes: readonly IUnwrappedQuote[], random: () => number = Math.random): IUnwrappedQuotePlacement[] {
	const placements: IUnwrappedQuotePlacement[] = [];
	const told = chapterIds.filter(id => quotes.some(quote => quote.topics.includes(id)));
	const after = pick(told, random);
	if (after) {
		const quote = pick(quotes.filter(quote => quote.topics.includes(after)), random)!;
		placements.push({ quote, after });
	}
	const closing = pick(quotes.filter(quote => quote.topics.includes('thanks') && !placements.some(placement => placement.quote === quote)), random);
	if (closing) {
		placements.push({ quote: closing });
	}
	return placements;
}
