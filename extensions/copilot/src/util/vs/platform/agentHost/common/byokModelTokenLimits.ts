//!!! DO NOT modify, this file was COPIED from 'microsoft/vscode'

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/*
 * The token limits of a BYOK model the user configures. The Copilot extension's
 * providers list models with these limits, and VS Code registers them with
 * agent hosts without waiting for the providers, so this module is their single
 * source of truth. The extension uses a copy made by
 * `extensions/copilot/script/setup/copySources.ts`, so this file must not
 * import anything.
 */

/** The token limits a BYOK model's settings declare. */
export interface IByokModelTokenLimitSettings {
	/**
	 * The maximum number of prompt (input) tokens. Optional when {@link contextWindow}
	 * is supplied, in which case it is derived as `contextWindow - maxOutputTokens`.
	 */
	readonly maxInputTokens?: number;
	readonly maxOutputTokens: number;
	/**
	 * The model's full context window (input + output) in tokens. Many providers
	 * publish this directly (e.g. "Context Length: 1M"). When set it is used as the
	 * source of truth for the context window; otherwise the window is derived as
	 * `maxInputTokens + maxOutputTokens` for backward compatibility.
	 */
	readonly contextWindow?: number;
}

/**
 * Resolves a model's token limits from its BYOK settings, honoring an explicit
 * {@link IByokModelTokenLimitSettings.contextWindow} when provided.
 *
 * - When `contextWindow` is set it is the source of truth for the full window and, if
 *   `maxInputTokens` is omitted, the prompt budget is derived as
 *   `contextWindow - maxOutputTokens`.
 * - Otherwise the window falls back to `maxInputTokens + maxOutputTokens` for backward
 *   compatibility.
 *
 * The returned limits are always internally consistent: `maxOutputTokens` is clamped so
 * it never exceeds the context window, and `maxInputTokens` is clamped to the remaining
 * budget (`contextWindow - maxOutputTokens`). This prevents invalid combinations such as
 * `maxOutputTokens > contextWindow`, or a `maxInputTokens` supplied alongside a smaller
 * `contextWindow` overflowing the window.
 */
export function resolveModelTokenLimits(settings: IByokModelTokenLimitSettings): { contextWindow: number; maxInputTokens: number; maxOutputTokens: number } {
	const contextWindow = settings.contextWindow ?? ((settings.maxInputTokens ?? 0) + settings.maxOutputTokens);
	// The output budget can never exceed the full window.
	const maxOutputTokens = Math.min(settings.maxOutputTokens, contextWindow);
	// The prompt budget is whatever remains after the output reservation; an explicitly
	// provided maxInputTokens is clamped to that remaining budget.
	const remainingInputBudget = Math.max(0, contextWindow - maxOutputTokens);
	const maxInputTokens = Math.min(settings.maxInputTokens ?? remainingInputBudget, remainingInputBudget);
	return { contextWindow, maxInputTokens, maxOutputTokens };
}
