/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';

/** A note from someone on the VS Code team, shown beside a page of the story. */
export interface IUnwrappedQuote {
	readonly id: string;
	readonly text: string;
	readonly name: string;
	/** Their job title. */
	readonly role: string;
	/** Their GitHub handle, without the @. */
	readonly handle: string;
	/**
	 * The pages the quote fits best, by page or chapter ID, such as `tokens` or `next`. Any quote can appear on any
	 * page, so keep them readable on their own.
	 */
	readonly topics: readonly string[];
	/** Sample data: the handle is made up, so no avatar is loaded for it. */
	readonly placeholder?: boolean;
	/** Whether the quote is about AI, so it is left out when AI features are turned off. */
	readonly ai?: boolean;
}

/**
 * Sample quotes with made-up people, to hold the place until the team sends real ones. Each page of a recap shows one,
 * in a new random order every time, so the pool can grow as large as the team likes.
 */
export function unwrappedQuotes(): readonly IUnwrappedQuote[] {
	const pm = localize('unwrapped.quote.role.pm', "Product Manager, VS Code");
	const engineer = localize('unwrapped.quote.role.engineer', "Software Engineer, VS Code");
	const designer = localize('unwrapped.quote.role.designer', "Designer, VS Code");
	const manager = localize('unwrapped.quote.role.manager', "Engineering Manager, VS Code");
	return [
		{
			id: 'sample-tokens', ai: true, topics: ['tokens'],
			text: localize('unwrapped.quote.tokens', "Every token is a question someone cared enough to ask. Thank you for asking so many good ones."),
			name: 'Sample Person A', role: pm, handle: 'sample-handle-a', placeholder: true,
		},
		{
			id: 'sample-rhythm', topics: ['rhythm', 'editorRhythm'],
			text: localize('unwrapped.quote.rhythm', "Late nights, early mornings, whatever your rhythm, we built the editor to keep up with it."),
			name: 'Sample Person B', role: engineer, handle: 'sample-handle-b', placeholder: true,
		},
		{
			id: 'sample-longest', ai: true, topics: ['longest'],
			text: localize('unwrapped.quote.longest', "Long turns mean big problems. We love seeing what you hand off to the agent."),
			name: 'Sample Person C', role: engineer, handle: 'sample-handle-c', placeholder: true,
		},
		{
			id: 'sample-models', ai: true, topics: ['models'],
			text: localize('unwrapped.quote.models', "Picking the right model for the job is a skill. You clearly have it."),
			name: 'Sample Person D', role: pm, handle: 'sample-handle-d', placeholder: true,
		},
		{
			id: 'sample-toolkit', ai: true, topics: ['toolkit'],
			text: localize('unwrapped.quote.toolkit', "Skills and MCP servers are how you teach VS Code your way of working. Keep building your toolkit."),
			name: 'Sample Person E', role: engineer, handle: 'sample-handle-e', placeholder: true,
		},
		{
			id: 'sample-languages', topics: ['languages', 'extensions'],
			text: localize('unwrapped.quote.languages', "Whatever language you write, someone on the team or in the community made it feel at home."),
			name: 'Sample Person F', role: designer, handle: 'sample-handle-f', placeholder: true,
		},
		{
			id: 'sample-commits', topics: ['commits', 'github'],
			text: localize('unwrapped.quote.commits', "Every commit is a small promise kept. Here's to all the ones you shipped this year."),
			name: 'Sample Person G', role: engineer, handle: 'sample-handle-g', placeholder: true,
		},
		{
			id: 'sample-editor', topics: ['editor', 'projects'],
			text: localize('unwrapped.quote.editor', "We see the editor as your workshop. Thanks for making it yours."),
			name: 'Sample Person H', role: manager, handle: 'sample-handle-h', placeholder: true,
		},
		{
			id: 'sample-thanks-1', topics: ['next'],
			text: localize('unwrapped.quote.thanks1', "Every feature we shipped this year started with feedback from someone like you. Thank you."),
			name: 'Sample Person I', role: pm, handle: 'sample-handle-i', placeholder: true,
		},
		{
			id: 'sample-thanks-2', topics: ['finale'],
			text: localize('unwrapped.quote.thanks2', "We read every issue you file. Keep them coming, they shape what we build next."),
			name: 'Sample Person J', role: engineer, handle: 'sample-handle-j', placeholder: true,
		},
		{
			id: 'sample-thanks-3', topics: ['intro', 'year'],
			text: localize('unwrapped.quote.thanks3', "Showing up is the hardest part. You did it all year, and we're glad you did it with us."),
			name: 'Sample Person K', role: designer, handle: 'sample-handle-k', placeholder: true,
		},
	];
}

/** Who said a quote, as one line. */
export function unwrappedQuoteAttribution(quote: IUnwrappedQuote): string {
	return localize('unwrapped.quote.attribution', "{0}, {1} (@{2})", quote.name, quote.role, quote.handle);
}

/**
 * Gives each page its own quote, shuffled again for every recap. A page gets a quote that names it when one is left,
 * otherwise the next one in the shuffle that no later page names. Quotes repeat only once every one has been shown.
 */
export function unwrappedQuotesForPages(pageIds: readonly string[], quotes: readonly IUnwrappedQuote[], random: () => number = Math.random): IUnwrappedQuote[] {
	const shuffled = [...quotes];
	for (let i = shuffled.length - 1; i > 0; i--) {
		const j = Math.min(i, Math.floor(random() * (i + 1)));
		[shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
	}
	const result: IUnwrappedQuote[] = [];
	let left: IUnwrappedQuote[] = [];
	pageIds.forEach((id, i) => {
		if (!shuffled.length) {
			return;
		}
		if (!left.length) {
			left = [...shuffled];
		}
		// Without a quote of its own, a page takes one that no later page is waiting for.
		const later = pageIds.slice(i + 1);
		const fits = left.findIndex(quote => quote.topics.includes(id));
		const spare = left.findIndex(quote => !quote.topics.some(topic => later.includes(topic)));
		const index = fits >= 0 ? fits : Math.max(0, spare);
		result.push(left.splice(index, 1)[0]);
	});
	return result;
}