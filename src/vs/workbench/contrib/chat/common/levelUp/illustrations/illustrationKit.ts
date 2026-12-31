/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../../../nls.js';

/**
 * An illustration that is rendered inline, so that it can use theme variables and animations.
 */
export interface ILevelUpIllustration {
	/** Width of the illustration's view box. */
	readonly width: number;
	/** Height of the illustration's view box. */
	readonly height: number;
	/** SVG markup whose colors use only `var(--vscode-*)` theme variables. */
	readonly markup: string;
	/** Styles for {@link markup}. Animations must end on the unanimated state, which is shown when motion is reduced. */
	readonly css: string;
}

/*
 * Shared parts for the animated "Level Up with Copilot" illustrations.
 *
 * Every illustration draws simplified VS Code UI in the same window, uses only theme colors, and
 * animates once. Each animation ends on its element's resting style, so the last frame is also
 * what shows when motion is reduced.
 */

/** The window that every illustration draws in. Illustrations show only this window. */
export const WINDOW = { x: 12, y: 34, width: 456, height: 274 } as const;
const TITLE_BAR_HEIGHT = 18;
/** Top of the window content, below its title bar. */
export const CONTENT_TOP = WINDOW.y + TITLE_BAR_HEIGHT;
export const WINDOW_RIGHT = WINDOW.x + WINDOW.width;
export const WINDOW_BOTTOM = WINDOW.y + WINDOW.height;

/** Editor window layout: the editor on the left, the Chat view on the right. */
export const EDITOR = { x: WINDOW.x, width: 250 } as const;
export const CHAT = { x: WINDOW.x + EDITOR.width, width: WINDOW.width - EDITOR.width } as const;
const TAB_HEIGHT = 18;
/** First line of editor content, below the tabs. */
export const EDITOR_TOP = CONTENT_TOP + TAB_HEIGHT + 8;

/** Agents window layout: the sessions list on the left, the session on the right. */
export const SESSIONS = { x: WINDOW.x, width: 138 } as const;
export const MAIN = { x: WINDOW.x + SESSIONS.width, width: WINDOW.width - SESSIONS.width } as const;

const codicons = {
	check: 'M14.34 3.86L5.84 11.86C5.65 12.05 5.34 12.04 5.15 11.85L1.65 8.35C1.45 8.16 1.45 7.84 1.65 7.65C1.84 7.45 2.16 7.45 2.35 7.65L5.51 10.8L13.66 3.14C13.86 2.95 14.18 2.96 14.36 3.16C14.55 3.36 14.54 3.68 14.34 3.86L14.34 3.86Z',
	passFilled: 'M1 8C1 4.14 4.14 1 8 1C11.86 1 15 4.14 15 8C15 11.86 11.86 15 8 15C4.14 15 1 11.86 1 8ZM7.35 10.35L11.35 6.35L11.35 6.35C11.55 6.16 11.55 5.84 11.35 5.65C11.16 5.45 10.84 5.45 10.65 5.65L7 9.29L5.35 7.65C5.16 7.45 4.84 7.45 4.65 7.65C4.45 7.84 4.45 8.16 4.65 8.35L6.65 10.35C6.74 10.45 6.87 10.5 7 10.5C7.13 10.5 7.26 10.45 7.35 10.35L7.35 10.35Z',
	sparkle: 'M6 10C5.81 10 5.62 9.94 5.47 9.83C5.31 9.72 5.19 9.56 5.13 9.38L4.78 8.3C4.72 8.12 4.62 7.95 4.51 7.79C4.46 7.74 4.42 7.68 4.36 7.63C4.18 7.45 3.95 7.3 3.7 7.22L2.63 6.87C2.45 6.81 2.29 6.69 2.18 6.54C2.06 6.38 2 6.2 2 6C2 5.81 2.06 5.62 2.17 5.47C2.28 5.31 2.43 5.19 2.62 5.13L3.7 4.78C3.94 4.69 4.16 4.55 4.35 4.37C4.53 4.18 4.66 3.96 4.75 3.72L5.1 2.63C5.17 2.44 5.29 2.28 5.45 2.17C5.6 2.06 5.79 2 5.98 2C6.17 2 6.36 2.06 6.51 2.17C6.67 2.28 6.79 2.43 6.85 2.61L7.2 3.7C7.29 3.95 7.43 4.18 7.61 4.36C7.8 4.55 8.03 4.69 8.28 4.78L9.35 5.12C9.54 5.18 9.71 5.31 9.83 5.47C9.94 5.63 10 5.81 10 6C10 6.19 9.94 6.38 9.83 6.53C9.72 6.69 9.57 6.81 9.39 6.87L8.3 7.22C8.05 7.31 7.82 7.45 7.64 7.64C7.45 7.82 7.31 8.05 7.22 8.3L6.88 9.37C6.81 9.55 6.69 9.71 6.54 9.83C6.38 9.94 6.19 10 6 10L6 10ZM3.15 6L4.01 6.26C4.41 6.4 4.77 6.62 5.07 6.92C5.15 7 5.23 7.09 5.3 7.18C5.48 7.42 5.63 7.69 5.73 7.99L6.01 8.84L6.27 7.99C6.4 7.59 6.63 7.22 6.93 6.93C7.22 6.63 7.59 6.4 7.99 6.27L8.85 5.99L7.97 5.72C7.57 5.59 7.2 5.37 6.91 5.07C6.61 4.77 6.38 4.41 6.25 4.01L5.97 3.14L5.71 4C5.57 4.4 5.35 4.76 5.06 5.06C4.77 5.36 4.41 5.58 4.02 5.72L3.15 6ZM11 14C10.83 14 10.67 13.95 10.53 13.85C10.4 13.76 10.3 13.62 10.24 13.46L9.99 12.69C9.94 12.53 9.85 12.39 9.73 12.27C9.61 12.15 9.47 12.06 9.31 12.01L8.55 11.76C8.38 11.7 8.24 11.6 8.15 11.46C8.07 11.36 8.03 11.24 8.01 11.12C7.99 11 8 10.87 8.03 10.75C8.07 10.63 8.14 10.53 8.22 10.44C8.31 10.35 8.42 10.28 8.53 10.24L9.31 9.99C9.46 9.93 9.6 9.84 9.72 9.73C9.83 9.61 9.92 9.46 9.97 9.31L10.22 8.54C10.26 8.43 10.33 8.32 10.42 8.23C10.51 8.14 10.61 8.07 10.73 8.03C10.85 8 10.98 7.99 11.1 8C11.23 8.02 11.34 8.07 11.45 8.14C11.58 8.24 11.68 8.38 11.74 8.53L11.99 9.31C12.04 9.47 12.13 9.61 12.25 9.73C12.37 9.84 12.51 9.93 12.67 9.99L13.44 10.23C13.56 10.27 13.67 10.34 13.76 10.43C13.85 10.51 13.92 10.62 13.96 10.74C14 10.86 14.01 10.99 13.99 11.12C13.97 11.24 13.92 11.36 13.85 11.46C13.75 11.6 13.62 11.7 13.46 11.76L12.69 12.01C12.53 12.06 12.38 12.15 12.27 12.27C12.15 12.39 12.06 12.53 12.01 12.69L11.76 13.45C11.7 13.61 11.6 13.75 11.46 13.85C11.32 13.95 11.16 14 11 14L11 14ZM9.44 11L9.62 11.06C9.93 11.16 10.21 11.33 10.44 11.56C10.67 11.79 10.84 12.07 10.94 12.38L11 12.56L11.06 12.38C11.16 12.07 11.33 11.79 11.56 11.56C11.79 11.33 12.07 11.16 12.38 11.06L12.56 11L12.36 10.94C12.05 10.84 11.77 10.66 11.55 10.44C11.32 10.21 11.15 9.93 11.04 9.62L10.98 9.44L10.93 9.62C10.82 9.92 10.65 10.2 10.43 10.43C10.2 10.66 9.93 10.83 9.63 10.94L9.44 11Z',
	file: 'M3 3C3 1.9 3.9 1 5 1L8.59 1C8.98 1 9.37 1.16 9.65 1.44L12.56 4.35C12.84 4.63 13 5.02 13 5.41L13 13C13 14.1 12.1 15 11 15L5 15C3.9 15 3 14.1 3 13L3 3ZM5 2C4.45 2 4 2.45 4 3L4 13C4 13.55 4.45 14 5 14L11 14C11.55 14 12 13.55 12 13L12 6L9.5 6C8.67 6 8 5.33 8 4.5L8 2L5 2ZM9 4.5C9 4.78 9.22 5 9.5 5L11.79 5L9 2.21L9 4.5Z',
	markdown: 'M14.15 9.15C14.34 8.95 14.66 8.95 14.85 9.15L14.86 9.15C15.05 9.34 15.05 9.66 14.86 9.85L12.86 11.85C12.76 11.95 12.25 11.95 12.15 11.85L10.15 9.85C9.95 9.66 9.95 9.34 10.15 9.15C10.34 8.95 10.66 8.95 10.86 9.15L12 10.29L12 3.5C12 3.22 12.23 3 12.5 3C12.78 3 13 3.22 13 3.5L13 10.29L14.15 9.15ZM8 11.5L8 4.83L5.38 7.83C5.19 8.05 4.81 8.05 4.62 7.83L2 4.83L2 11.5C2 11.78 1.78 12 1.5 12C1.22 12 1 11.78 1 11.5L1 3.5C1 3.29 1.13 3.11 1.32 3.03C1.52 2.96 1.74 3.01 1.88 3.17L5 6.74L8.12 3.17C8.26 3.01 8.48 2.96 8.68 3.03C8.87 3.11 9 3.29 9 3.5L9 11.5C9 11.78 8.78 12 8.5 12C8.22 12 8 11.78 8 11.5L8 11.5Z',
	discard: 'M4 2.5L4 6.34L7.17 3.17C8.73 1.61 11.27 1.61 12.83 3.17C14.39 4.73 14.39 7.27 12.83 8.83L7.8 13.85C7.61 14.05 7.29 14.05 7.1 13.85C6.9 13.66 6.9 13.34 7.1 13.15L12.12 8.12C13.29 6.95 13.29 5.05 12.12 3.88C10.95 2.71 9.05 2.71 7.88 3.88L4.76 7L8.5 7C8.78 7 9 7.22 9 7.5C9 7.78 8.78 8 8.5 8L3.6 8C3.27 8 3 7.73 3 7.4L3 2.5C3 2.22 3.22 2 3.5 2C3.78 2 4 2.22 4 2.5L4 2.5Z',
	gitBranch: 'M11.5 3C12.88 3 14 4.12 14 5.5C14 6.72 13.12 7.74 11.95 7.95C11.74 9.11 10.72 10 9.5 10L6.5 10C5.82 10 5.26 10.45 5.07 11.07C6.17 11.33 7 12.32 7 13.5C7 14.88 5.88 16 4.5 16C3.12 16 2 14.88 2 13.5C2 12.29 2.86 11.28 4 11.05L4 4.95C2.86 4.72 2 3.71 2 2.5C2 1.12 3.12 1.43e-06 4.5 1.43e-06C5.88 1.43e-06 7 1.12 7 2.5C7 3.71 6.14 4.72 5 4.95L5 9.51C5.42 9.2 5.93 9 6.5 9L9.5 9C10.18 9 10.74 8.55 10.93 7.93C9.83 7.67 9 6.68 9 5.5C9 4.12 10.12 3 11.5 3L11.5 3ZM4.5 1C3.67 1 3 1.67 3 2.5C3 3.33 3.67 4 4.5 4C5.33 4 6 3.33 6 2.5C6 1.67 5.33 1 4.5 1ZM10 5.5C10 6.33 10.67 7 11.5 7C12.33 7 13 6.33 13 5.5C13 4.67 12.33 4 11.5 4C10.67 4 10 4.67 10 5.5ZM4.5 15C5.33 15 6 14.33 6 13.5C6 12.67 5.33 12 4.5 12C3.67 12 3 12.67 3 13.5C3 14.33 3.67 15 4.5 15Z',
	folder: 'M5.59 2C5.98 2 6.37 2.16 6.65 2.44L8.21 4L12.5 4C13.88 4 15 5.12 15 6.5L15 11.5C15 12.88 13.88 14 12.5 14L3.5 14C2.12 14 1 12.88 1 11.5L1 4.5C1 3.12 2.12 2 3.5 2L5.59 2ZM7.29 4.5L5.94 3.15C5.85 3.05 5.72 3 5.59 3L3.5 3C2.67 3 2 3.67 2 4.5L2 6L5.59 6C5.72 6 5.85 5.95 5.94 5.85L7.29 4.5ZM12.5 13C13.33 13 14 12.33 14 11.5L14 6.5C14 5.67 13.33 5 12.5 5L8.21 5L6.65 6.56C6.37 6.84 5.98 7 5.59 7L2 7L2 11.5C2 12.33 2.67 13 3.5 13L12.5 13Z',
	globe: 'M1 8C1 4.14 4.14 1 8 1C11.86 1 15 4.14 15 8C15 11.86 11.86 15 8 15C4.14 15 1 11.86 1 8ZM9.71 5C9.31 3.09 8.58 2 8 2C7.42 2 6.68 3.09 6.29 5L9.71 5ZM5.28 5C5.48 3.94 5.8 2.98 6.23 2.27C4.77 2.72 3.56 3.71 2.81 5L5.28 5ZM9.77 2.27C10.2 2.98 10.52 3.94 10.72 5L13.2 5C12.45 3.71 11.23 2.72 9.77 2.27ZM2.34 6C2.12 6.63 2 7.3 2 8C2 8.7 2.12 9.37 2.34 10L5.12 10C5.04 9.34 5 8.67 5 8C5 7.33 5.04 6.66 5.12 6L2.34 6ZM6 8C6 8.72 6.04 9.39 6.12 10L9.88 10C9.95 9.39 10 8.72 10 8C10 7.28 9.96 6.61 9.88 6L6.12 6C6.04 6.61 6 7.28 6 8L6 8ZM14 8C14 7.3 13.88 6.63 13.66 6L10.88 6C10.96 6.66 11 7.33 11 8C11 8.67 10.96 9.34 10.88 10L13.66 10C13.88 9.37 14 8.7 14 8ZM6.22 13.73C5.8 13.02 5.48 12.06 5.28 11L2.8 11C3.55 12.29 4.77 13.28 6.22 13.73ZM6.29 11C6.69 12.91 7.42 14 8 14L8 14C8.58 14 9.32 12.91 9.71 11L6.29 11ZM10.72 11C10.52 12.06 10.2 13.02 9.77 13.73C11.23 13.28 12.44 12.29 13.19 11L10.72 11Z',
	commentDiscussion: 'M13.5 7C13.9 7 14.28 7.16 14.56 7.44C14.84 7.72 15 8.1 15 8.5L15 11.5C15 11.9 14.84 12.28 14.56 12.56C14.28 12.84 13.9 13 13.5 13L13 13L13 14.5C13 14.6 12.97 14.7 12.92 14.78C12.86 14.86 12.78 14.92 12.69 14.96C12.63 14.99 12.57 15 12.5 15C12.43 15 12.37 14.99 12.31 14.96C12.25 14.94 12.19 14.9 12.15 14.85L10.29 13L8.5 13C8.1 13 7.72 12.84 7.44 12.56C7.16 12.28 7 11.9 7 11.5L7 11.05L4.59 12.81C3.93 13.29 3 12.82 3 12L3 11C1.9 11 1 10.1 1 9L1 4C1 2.9 1.9 2 3 2L11 2C12.1 2 13 2.9 13 4L13 7L13.5 7ZM4 12L6.75 10L7 10L7 8.5C7 8.1 7.16 7.72 7.44 7.44C7.72 7.16 8.1 7 8.5 7L12 7L12 4C12 3.45 11.55 3 11 3L3 3C2.45 3 2 3.45 2 4L2 9C2 9.55 2.45 10 3 10L4 10L4 12ZM13.85 11.85C13.95 11.76 14 11.63 14 11.5L14 8.5C14 8.37 13.95 8.24 13.85 8.15C13.76 8.05 13.63 8 13.5 8L8.5 8C8.37 8 8.24 8.05 8.15 8.15C8.05 8.24 8 8.37 8 8.5L8 11.5C8 11.63 8.05 11.76 8.15 11.85C8.24 11.95 8.37 12 8.5 12L10.5 12C10.57 12 10.63 12.01 10.69 12.04C10.75 12.06 10.81 12.1 10.85 12.15L12 13.29L12 12.5C12 12.37 12.05 12.24 12.15 12.15C12.24 12.05 12.37 12 12.5 12L13.5 12C13.63 12 13.76 11.95 13.85 11.85L13.85 11.85Z',
	send: 'M14.72 7.55C14.89 7.64 15 7.81 15 8C15 8.19 14.89 8.36 14.72 8.45L1.72 14.95C1.54 15.04 1.33 15.01 1.18 14.88C1.02 14.75 0.96 14.54 1.02 14.35L2.98 8L1.02 1.65C0.96 1.46 1.02 1.25 1.18 1.12C1.33 0.99 1.54 0.96 1.72 1.05L14.72 7.55ZM13.38 8L2.32 2.47L3.87 7.5L9.5 7.5C9.78 7.5 10 7.72 10 8C10 8.28 9.78 8.5 9.5 8.5L3.87 8.5L2.32 13.53L13.38 8Z',
	plug: 'M9.5 1C9.78 1 10 1.22 10 1.5L10 4L10.72 4C11.43 4 12 4.57 12 5.28L12 8C12 10.04 10.47 11.72 8.5 11.97L8.5 14.5C8.5 14.78 8.28 15 8 15C7.72 15 7.5 14.78 7.5 14.5L7.5 11.97C5.53 11.72 4 10.04 4 8L4 5.28C4 4.57 4.57 4 5.28 4L6 4L6 1.5C6 1.22 6.22 1 6.5 1C6.78 1 7 1.22 7 1.5L7 4L9 4L9 1.5C9 1.22 9.22 1 9.5 1ZM8 11C9.65 11 11 9.65 11 8L11 8L11 5.28C11 5.13 10.88 5 10.72 5L5.28 5C5.12 5 5 5.13 5 5.28L5 8C5 9.65 6.35 11 8 11L8 11Z',
	book: 'M1 3.5C1 2.67 1.67 2 2.5 2L6 2C6.82 2 7.54 2.39 8 3C8.46 2.39 9.18 2 10 2L13.5 2C14.33 2 15 2.67 15 3.5L15 12.5C15 13.33 14.33 14 13.5 14L10 14C9.18 14 8.46 13.61 8 13C7.54 13.61 6.82 14 6 14L2.5 14C1.67 14 1 13.33 1 12.5L1 3.5ZM6 13C6.83 13 7.5 12.33 7.5 11.5L7.5 4.5C7.5 3.67 6.83 3 6 3L2.5 3C2.22 3 2 3.22 2 3.5L2 12.5C2 12.78 2.22 13 2.5 13L6 13ZM10 3C9.17 3 8.5 3.67 8.5 4.5L8.5 11.5C8.5 12.33 9.17 13 10 13L13.5 13C13.78 13 14 12.78 14 12.5L14 3.5C14 3.22 13.78 3 13.5 3L10 3Z',
	error: 'M1 8C1 4.14 4.14 1 8 1C11.86 1 15 4.14 15 8C15 11.86 11.86 15 8 15C4.14 15 1 11.86 1 8ZM2 8C2 11.31 4.69 14 8 14C11.31 14 14 11.31 14 8C14 4.69 11.31 2 8 2C4.69 2 2 4.69 2 8ZM10.85 10.15C11.05 10.34 11.05 10.66 10.85 10.85C10.76 10.95 10.63 11 10.5 11C10.37 11 10.24 10.95 10.15 10.85L8 8.71L5.85 10.85C5.76 10.95 5.63 11 5.5 11C5.37 11 5.24 10.95 5.15 10.85C4.95 10.66 4.95 10.34 5.15 10.15L7.29 8L5.15 5.85C4.95 5.66 4.95 5.34 5.15 5.15C5.34 4.95 5.66 4.95 5.85 5.15L8 7.29L10.15 5.15C10.34 4.95 10.66 4.95 10.85 5.15C11.05 5.34 11.05 5.66 10.85 5.85L10.85 5.85L8.71 8L10.85 10.15Z',
	issues: 'M8 1C11.86 1 15 4.14 15 8C15 11.86 11.86 15 8 15C4.14 15 1 11.86 1 8C1 4.14 4.14 1 8 1ZM8 14C11.31 14 14 11.31 14 8C14 4.69 11.31 2 8 2C4.69 2 2 4.69 2 8C2 11.31 4.69 14 8 14ZM9 8C9 8.55 8.55 9 8 9C7.45 9 7 8.55 7 8C7 7.45 7.45 7 8 7C8.55 7 9 7.45 9 8Z',
	symbolColor: 'M3.33 10C2.05 10 1 8.96 1 7.67C1 3.8 4.13 1 8 1L8 1C11.87 1 15 4.13 15 8C15 11.22 13.65 15 10.5 15C8.57 15 7 13.43 7 11.5L7 10.25C7 9.61 6.64 9 6 9C4.72 9 4.75 10 3.33 10L3.33 10ZM8 11.5C8 12.88 9.12 14 10.5 14L10.5 14C13.07 14 14 10.41 14 8C14 4.69 11.31 2 8 2C4.58 2 2 4.44 2 7.67C2 8.4 2.6 9 3.33 9C3.72 9 3.85 8.9 4.14 8.69C4.5 8.41 5.04 8 6 8C7.14 8 8 8.97 8 10.25L8 11.5ZM7 4C7 3.45 7.45 3 8 3C8.55 3 9 3.45 9 4C9 4.55 8.55 5 8 5C7.45 5 7 4.55 7 4L7 4ZM4 5C4 4.45 4.45 4 5 4C5.55 4 6 4.45 6 5C6 5.55 5.55 6 5 6C4.45 6 4 5.55 4 5ZM12 5C12 5.55 11.55 6 11 6C10.45 6 10 5.55 10 5C10 4.45 10.45 4 11 4C11.55 4 12 4.45 12 5ZM11 8C11 7.45 11.45 7 12 7C12.55 7 13 7.45 13 8C13 8.55 12.55 9 12 9C11.45 9 11 8.55 11 8ZM10 11C10 10.45 10.45 10 11 10C11.55 10 12 10.45 12 11C12 11.55 11.55 12 11 12C10.45 12 10 11.55 10 11Z',
	add: 'M7.5 1C7.78 1 8 1.22 8 1.5L8 7L13.5 7C13.78 7 14 7.22 14 7.5C14 7.78 13.78 8 13.5 8L8 8L8 13.5C8 13.78 7.78 14 7.5 14C7.22 14 7 13.78 7 13.5L7 8L1.5 8C1.22 8 1 7.78 1 7.5C1 7.22 1.22 7 1.5 7L7 7L7 1.5C7 1.22 7.22 1 7.5 1Z',
	listUnordered: 'M3 3.5C3 4.05 2.55 4.5 2 4.5C1.45 4.5 1 4.05 1 3.5C1 2.95 1.45 2.5 2 2.5C2.55 2.5 3 2.95 3 3.5ZM5 3.5C5 3.22 5.22 3 5.5 3L14.5 3C14.78 3 15 3.22 15 3.5C15 3.78 14.78 4 14.5 4L5.5 4C5.22 4 5 3.78 5 3.5ZM3 8C3 8.55 2.55 9 2 9C1.45 9 1 8.55 1 8C1 7.45 1.45 7 2 7C2.55 7 3 7.45 3 8ZM14.5 7.5C14.78 7.5 15 7.72 15 8C15 8.28 14.78 8.5 14.5 8.5L5.5 8.5C5.22 8.5 5 8.28 5 8C5 7.72 5.22 7.5 5.5 7.5L14.5 7.5ZM1 12.5C1 11.95 1.45 11.5 2 11.5C2.55 11.5 3 11.95 3 12.5C3 13.05 2.55 13.5 2 13.5C1.45 13.5 1 13.05 1 12.5ZM5 12.5C5 12.22 5.22 12 5.5 12L14.5 12C14.78 12 15 12.22 15 12.5C15 12.78 14.78 13 14.5 13L5.5 13C5.22 13 5 12.78 5 12.5Z',
	gitMerge: 'M9.93 6.56C10.37 6.2 10.93 6 11.5 6C11.97 6 12.44 6.13 12.84 6.39C13.24 6.64 13.56 7 13.76 7.43C13.96 7.86 14.04 8.34 13.98 8.81C13.92 9.28 13.73 9.72 13.43 10.09C13.13 10.45 12.73 10.73 12.28 10.87C11.83 11.02 11.35 11.04 10.89 10.92C10.43 10.81 10.02 10.57 9.69 10.22C9.36 9.88 9.14 9.45 9.05 8.99C7.57 8.92 6.15 8.39 5 7.47L5 10.05C5.61 10.17 6.15 10.52 6.51 11.02C6.88 11.52 7.05 12.13 6.99 12.75C6.93 13.37 6.64 13.94 6.18 14.35C5.72 14.77 5.12 15 4.5 15C3.88 15 3.28 14.77 2.82 14.35C2.36 13.94 2.07 13.37 2.01 12.75C1.95 12.13 2.12 11.52 2.49 11.02C2.85 10.52 3.39 10.17 4 10.05L4 5.95C3.4 5.83 2.86 5.49 2.49 4.99C2.12 4.5 1.95 3.89 2.01 3.27C2.06 2.66 2.34 2.09 2.8 1.67C3.25 1.25 3.84 1.01 4.45 1C5.07 0.99 5.67 1.21 6.13 1.61C6.6 2.01 6.9 2.57 6.98 3.18C7.06 3.8 6.9 4.41 6.55 4.92C6.2 5.43 5.68 5.79 5.08 5.93C5.47 6.96 7.17 7.86 9.05 7.98C9.17 7.42 9.48 6.92 9.93 6.56L9.93 6.56ZM3.25 2.67C3.09 2.91 3 3.2 3 3.5C3 3.9 3.16 4.28 3.44 4.56C3.72 4.84 4.1 5 4.5 5C4.8 5 5.09 4.91 5.33 4.75C5.58 4.58 5.77 4.35 5.89 4.07C6 3.8 6.03 3.5 5.97 3.21C5.91 2.92 5.77 2.65 5.56 2.44C5.35 2.23 5.08 2.09 4.79 2.03C4.5 1.97 4.2 2 3.93 2.11C3.65 2.23 3.42 2.42 3.25 2.67L3.25 2.67ZM10.67 9.75C10.91 9.91 11.2 10 11.5 10C11.9 10 12.28 9.84 12.56 9.56C12.84 9.28 13 8.9 13 8.5C13 8.2 12.91 7.91 12.75 7.67C12.58 7.42 12.35 7.23 12.07 7.11C11.8 7 11.5 6.97 11.21 7.03C10.92 7.09 10.65 7.23 10.44 7.44C10.23 7.65 10.09 7.92 10.03 8.21C9.97 8.5 10 8.8 10.11 9.07C10.23 9.35 10.42 9.58 10.67 9.75L10.67 9.75ZM5.75 13.33C5.91 13.09 6 12.8 6 12.5C6 12.1 5.84 11.72 5.56 11.44C5.28 11.16 4.9 11 4.5 11C4.2 11 3.91 11.09 3.67 11.25C3.42 11.42 3.23 11.65 3.11 11.93C3 12.2 2.97 12.5 3.03 12.79C3.09 13.08 3.23 13.35 3.44 13.56C3.65 13.77 3.92 13.91 4.21 13.97C4.5 14.03 4.8 14 5.07 13.89C5.35 13.77 5.58 13.58 5.75 13.33L5.75 13.33Z',
	copilot: 'M0.5 11.06L0.5 9.23C0.58 8.64 1.13 7.65 1.99 7.29C2 7.22 2.01 7.16 2.02 7.08C2.05 6.91 2.08 6.72 2.14 6.51C1.95 6.03 1.9 5.49 1.9 4.96C1.9 4.14 2.02 3.3 2.55 2.63C3.09 1.94 3.95 1.58 5.1 1.45C6.23 1.32 7.22 1.48 7.86 2.17C7.91 2.22 7.95 2.27 7.99 2.32C8.03 2.27 8.08 2.21 8.12 2.17C8.76 1.48 9.75 1.33 10.88 1.45C12.03 1.58 12.89 1.95 13.43 2.63C13.96 3.3 14.08 4.14 14.08 4.96C14.08 5.5 14.03 6.04 13.84 6.51C13.9 6.72 13.93 6.91 13.96 7.08L13.99 7.29C14.86 7.65 15.42 8.67 15.48 9.25L15.5 9.27L15.5 11.03C15.5 11.75 12.36 14.59 8 14.59C3.64 14.59 0.62 11.85 0.5 11.06ZM10.73 2.85C9.75 2.74 9.34 2.94 9.15 3.13C8.96 3.34 8.81 3.77 8.92 4.64C9.01 5.32 9.2 5.79 9.5 6.1C9.78 6.39 10.23 6.61 11.04 6.61C11.9 6.61 12.24 6.42 12.39 6.25C12.56 6.06 12.68 5.71 12.68 4.96L12.69 4.97C12.69 4.25 12.57 3.81 12.34 3.51C12.12 3.23 11.69 2.96 10.73 2.85L10.73 2.85ZM4.95 6.62C5.75 6.62 6.21 6.4 6.49 6.11C6.79 5.81 6.98 5.33 7.07 4.65C7.18 3.77 7.04 3.34 6.84 3.14C6.66 2.95 6.24 2.75 5.26 2.86C4.3 2.97 3.87 3.24 3.65 3.52C3.42 3.81 3.3 4.26 3.3 4.98L3.31 4.97C3.31 5.71 3.43 6.07 3.6 6.26C3.75 6.43 4.09 6.62 4.95 6.62ZM11.05 8.01C9.98 8.01 9.12 7.7 8.51 7.08C8.31 6.87 8.14 6.64 8 6.38C7.86 6.63 7.69 6.87 7.49 7.08C6.88 7.7 6.02 8.01 4.95 8.01C4.34 8.01 3.79 7.93 3.33 7.74L3.31 7.85L3.31 11.84C3.7 12.14 5.86 13.18 8 13.18C10.14 13.18 12.3 12.14 12.69 11.84L12.69 7.85L12.67 7.74C12.21 7.94 11.66 8.01 11.05 8.01ZM5.66 11.07L5.66 9.66C5.66 9.27 5.97 8.96 6.36 8.96C6.75 8.96 7.06 9.27 7.06 9.66L7.06 11.07C7.06 11.46 6.75 11.77 6.36 11.77C5.97 11.77 5.66 11.46 5.66 11.07ZM8.94 9.66C8.94 9.27 9.25 8.96 9.64 8.96C10.03 8.96 10.34 9.27 10.34 9.66L10.34 11.07C10.34 11.46 10.03 11.77 9.64 11.77C9.25 11.77 8.94 11.46 8.94 11.07L8.94 9.66Z',
	watch: 'M11 4.28C11.61 4.63 12 5.28 12 6L12.5 6C12.78 6 13 6.22 13 6.5L13 8.5C13 8.78 12.78 9 12.5 9L12 9L12 10C12 10.72 11.61 11.37 11 11.73L11 13.5C11 14.33 10.33 15 9.5 15L6.5 15C5.67 15 5 14.33 5 13.5L5 11.73C4.39 11.37 4 10.72 4 10L4 6C4 5.28 4.39 4.63 5 4.28L5 2.5C5 1.67 5.67 1 6.5 1L9.5 1C10.33 1 11 1.67 11 2.5L11 4.28ZM6.5 2C6.22 2 6 2.22 6 2.5L6 4L10 4L10 2.5C10 2.22 9.77 2 9.5 2L6.5 2ZM10.33 10.94C10.73 10.8 11 10.42 11 10L11 6C11 5.58 10.73 5.2 10.33 5.06C10.21 5.02 10.1 5 10 5L6 5C5.9 5 5.79 5.02 5.67 5.06C5.27 5.21 5 5.58 5 6L5 10C5 10.42 5.27 10.8 5.67 10.94C5.79 10.98 5.9 11 6 11L10 11C10.1 11 10.21 10.98 10.33 10.94ZM9.5 14C9.77 14 10 13.78 10 13.5L10 12L6 12L6 13.5C6 13.78 6.22 14 6.5 14L9.5 14Z',
	layers: 'M2.49 5.86C2.19 5.68 2 5.35 2 5C2 4.65 2.19 4.32 2.49 4.14L7.49 1.14C7.79 0.96 8.21 0.95 8.52 1.14L13.51 4.14C13.81 4.32 14 4.65 14 5C14 5.35 13.81 5.68 13.51 5.86L8.51 8.86C8.36 8.95 8.18 9 8 9C7.82 9 7.64 8.95 7.49 8.86L2.49 5.86ZM8 8L13 5L8 2L3 5L8 8ZM13.85 6.99C13.95 7.14 14 7.32 14 7.5C14 7.85 13.81 8.18 13.51 8.36L8.51 11.36C8.36 11.45 8.18 11.5 8 11.5C7.82 11.5 7.64 11.45 7.49 11.36L2.49 8.36C2.19 8.18 2 7.85 2 7.5C2 7.32 2.05 7.14 2.15 6.99L8 10.5L13.85 6.99ZM2.15 9.49L8 13L13.85 9.49C13.95 9.64 14 9.82 14 10C14 10.35 13.81 10.68 13.51 10.86L8.51 13.86C8.36 13.95 8.18 14 8 14C7.82 14 7.64 13.95 7.49 13.86L2.49 10.86C2.19 10.68 2 10.35 2 10C2 9.82 2.05 9.64 2.15 9.49L2.15 9.49Z',
	chevronDown: 'M7.65 10.35L3.15 5.85C2.95 5.66 2.95 5.34 3.15 5.15C3.34 4.95 3.66 4.95 3.85 5.15L8 9.29L12.15 5.15C12.34 4.95 12.66 4.95 12.85 5.15C13.05 5.34 13.05 5.66 12.85 5.85L8.35 10.35C8.16 10.55 7.84 10.55 7.65 10.35Z',
	comment: 'M12.5 2C13.88 2 15 3.12 15 4.5L15 9.5C15 10.88 13.88 12 12.5 12L8.69 12L5.63 14.68C4.99 15.23 4 14.78 4 13.94L4 12L3.5 12C2.12 12 1 10.88 1 9.5L1 4.5C1 3.12 2.12 2 3.5 2L12.5 2ZM2 9.5C2 10.33 2.67 11 3.5 11L5 11L5 13.9L8.31 11L12.5 11C13.33 11 14 10.33 14 9.5L14 4.5C14 3.67 13.33 3 12.5 3L3.5 3C2.67 3 2 3.67 2 4.5L2 9.5Z',
	browser: 'M1 4C1 2.34 2.34 1 4 1L12 1C13.66 1 15 2.34 15 4L15 12C15 13.66 13.66 15 12 15L4 15C2.34 15 1 13.66 1 12L1 4ZM4 2C2.9 2 2 2.9 2 4L14 4C14 2.9 13.1 2 12 2L4 2ZM12 14C13.1 14 14 13.1 14 12L14 5L2 5L2 12C2 13.1 2.9 14 4 14L12 14Z',
	inspect: 'M13 2C14.1 2 15 2.9 15 4L15 10C15 10.81 14.52 11.5 13.84 11.82C13.77 11.68 13.67 11.55 13.56 11.44L13.11 10.99C13.61 10.94 14 10.51 14 10L14 4C14 3.45 13.55 3 13 3L3 3C2.45 3 2 3.45 2 4L2 10C2 10.55 2.45 11 3 11L7 11L7 12L3 12C1.9 12 1 11.1 1 10L1 4C1 2.9 1.9 2 3 2L13 2ZM8.31 8.04C8.5 7.96 8.71 8 8.85 8.15L12.85 12.15C13 12.29 13.04 12.5 12.96 12.69C12.88 12.88 12.7 13 12.5 13L10.25 13L8.9 14.8C8.77 14.97 8.55 15.04 8.34 14.97C8.14 14.91 8 14.72 8 14.5L8 8.5C8 8.3 8.12 8.12 8.31 8.04ZM11.29 12L9 9.71L9 13L9.6 12.2C9.69 12.07 9.84 12 10 12L11.29 12Z',
	play: 'M13.24 6.69C14.26 7.27 14.26 8.73 13.24 9.31L5.24 13.81C4.24 14.37 3 13.65 3 12.5L3 3.5C3 2.35 4.24 1.63 5.24 2.19L13.24 6.69ZM4 12.5C4 12.88 4.41 13.12 4.75 12.94L12.75 8.44C13.09 8.24 13.09 7.76 12.75 7.56L4.75 3.06C4.41 2.88 4 3.12 4 3.5L4 12.5Z',
	refresh: 'M8 3C5.24 3 3 5.24 3 8C3 10.76 5.24 13 8 13C10.61 13 12.75 11 12.98 8.46C13 8.18 13.25 7.98 13.52 8C13.8 8.03 14 8.27 13.98 8.54C13.7 11.6 11.13 14 8 14C4.69 14 2 11.31 2 8C2 4.69 4.69 2 8 2C9.79 2 11.4 2.79 12.5 4.03L12.5 2.5C12.5 2.22 12.72 2 13 2C13.28 2 13.5 2.22 13.5 2.5L13.5 5.5C13.5 5.78 13.28 6 13 6L12.91 6C12.9 6 12.9 6 12.89 6L10 6C9.72 6 9.5 5.78 9.5 5.5C9.5 5.22 9.72 5 10 5L12 5C11.09 3.78 9.64 3 8 3L8 3Z',
	gitPullRequest: 'M3.5 1C4.88 1 6 2.12 6 3.5C6 4.71 5.14 5.72 4 5.95L4 10.05C5.14 10.28 6 11.29 6 12.5C6 13.88 4.88 15 3.5 15C2.12 15 1 13.88 1 12.5C1 11.29 1.86 10.28 3 10.05L3 5.95C1.86 5.72 1 4.71 1 3.5C1 2.12 2.12 1 3.5 1L3.5 1ZM10.5 3C11.88 3 13 4.12 13 5.5L13 10.05C14.14 10.28 15 11.29 15 12.5C15 13.88 13.88 15 12.5 15C11.12 15 10 13.88 10 12.5C10 11.29 10.86 10.28 12 10.05L12 5.5C12 4.67 11.33 4 10.5 4L8.71 4L9.85 5.15C10.05 5.34 10.05 5.66 9.85 5.85C9.66 6.05 9.34 6.05 9.15 5.85L7.15 3.85C6.95 3.66 6.95 3.34 7.15 3.15L9.15 1.15C9.34 0.95 9.66 0.95 9.85 1.15C10.05 1.34 10.05 1.66 9.85 1.85L8.71 3L10.5 3ZM3.5 2C2.67 2 2 2.67 2 3.5C2 4.33 2.67 5 3.5 5C4.33 5 5 4.33 5 3.5C5 2.67 4.33 2 3.5 2ZM3.5 14C4.33 14 5 13.33 5 12.5C5 11.67 4.33 11 3.5 11C2.67 11 2 11.67 2 12.5C2 13.33 2.67 14 3.5 14ZM11 12.5C11 13.33 11.67 14 12.5 14C13.33 14 14 13.33 14 12.5C14 11.67 13.33 11 12.5 11C11.67 11 11 11.67 11 12.5Z',
	worktree: 'M14.85 12.85L12.85 14.85C12.66 15.05 12.34 15.05 12.15 14.85C12.05 14.76 12 14.63 12 14.5C12 14.37 12.05 14.24 12.15 14.15L13.29 13L8.5 13C7.67 13 7 12.33 7 11.5L7 9L1.5 9C1.22 9 1 8.78 1 8.5C1 8.22 1.22 8 1.5 8L7 8L7 5.5C7 4.67 7.67 4 8.5 4L13.29 4L12.15 2.85C11.95 2.66 11.95 2.34 12.15 2.15C12.34 1.95 12.66 1.95 12.85 2.15L14.85 4.15C15.05 4.34 15.05 4.66 14.85 4.85L12.85 6.85C12.66 7.05 12.34 7.05 12.15 6.85C12.05 6.76 12 6.63 12 6.5C12 6.37 12.05 6.24 12.15 6.15L13.29 5L8.5 5C8.23 5 8 5.23 8 5.5L8 11.5C8 11.78 8.23 12 8.5 12L13.29 12L12.15 10.85C11.95 10.66 11.95 10.34 12.15 10.15C12.34 9.95 12.66 9.95 12.85 10.15L14.85 12.15C15.05 12.34 15.05 12.66 14.85 12.85Z',
	shareWindow: 'M4 3C4 1.9 4.9 1 6 1L14 1C15.1 1 16 1.9 16 3L16 9C16 10.1 15.1 11 14 11L12 11L12 13C12 14.1 11.1 15 10 15L2 15C0.9 15 0 14.1 0 13L0 7C0 5.9 0.9 5 2 5L4 5L4 3ZM14 10C14.55 10 15 9.55 15 9L15 3C15 2.45 14.55 2 14 2L6 2C5.45 2 5 2.45 5 3L5 5L10 5C11.1 5 12 5.9 12 7L12 10L14 10ZM10 14C10.55 14 11 13.55 11 13L11 11L6 11C4.9 11 4 10.1 4 9L4 6L2 6C1.45 6 1 6.45 1 7L1 13C1 13.55 1.45 14 2 14L10 14Z',
	repo: 'M13 11.5C13 11.78 12.78 12 12.5 12L4 12L4 13C4 13.55 4.45 14 5 14L5 13.5C5 13.22 5.22 13 5.5 13L7.5 13C7.78 13 8 13.22 8 13.5L8 14L12.5 14C12.78 14 13 14.22 13 14.5C13 14.78 12.78 15 12.5 15L8 15L8 15.5C8 15.7 7.88 15.89 7.69 15.96C7.63 15.99 7.56 16 7.5 16C7.37 16 7.24 15.95 7.15 15.85L6.5 15.21L5.85 15.85C5.71 16 5.49 16.04 5.31 15.96C5.12 15.89 5 15.7 5 15.5L5 15C3.9 15 3 14.11 3 13L3 3C3 1.9 3.9 1 5 1L11 1C12.11 1 13 1.9 13 3L13 11.5ZM5 2C4.45 2 4 2.45 4 3L4 11L12 11L12 3C12 2.45 11.55 2 11 2L5 2Z',
	lightbulb: 'M2.75 6.25C2.75 2.96 5.42 1 8 1C10.9 1 13.25 3.36 13.25 6.25C13.25 8.17 12.36 9.18 11.78 9.86C11.59 10.07 11.4 10.29 11.37 10.4L10.43 13.89C10.26 14.54 9.66 15 8.98 15L7.02 15C6.34 15 5.74 14.54 5.57 13.89L4.63 10.4C4.6 10.29 4.41 10.07 4.22 9.86C3.64 9.18 2.75 8.17 2.75 6.25L2.75 6.25ZM10.41 10.14C10.5 9.8 10.74 9.52 11.02 9.2C11.57 8.57 12.25 7.79 12.25 6.25C12.25 3.91 10.34 2 8 2C5.91 2 3.75 3.59 3.75 6.25C3.75 7.79 4.43 8.57 4.98 9.2C5.26 9.52 5.5 9.8 5.59 10.14L5.83 11L10.17 11L10.41 10.14ZM8.98 14C9.21 14 9.41 13.85 9.47 13.63L9.91 12L6.1 12L6.53 13.63C6.59 13.85 6.79 14 7.02 14L8.98 14Z',
	calendar: 'M1 4C1 2.34 2.34 1 4 1L12 1C13.66 1 15 2.34 15 4L15 12C15 13.66 13.66 15 12 15L4 15C2.34 15 1 13.66 1 12L1 4ZM4 2C2.9 2 2 2.9 2 4L14 4C14 2.9 13.11 2 12 2L4 2ZM12 14C13.11 14 14 13.11 14 12L14 5L2 5L2 12C2 13.11 2.9 14 4 14L12 14ZM6 8C6 8.55 5.55 9 5 9C4.45 9 4 8.55 4 8C4 7.45 4.45 7 5 7C5.55 7 6 7.45 6 8ZM9 8C9 8.55 8.55 9 8 9C7.45 9 7 8.55 7 8C7 7.45 7.45 7 8 7C8.55 7 9 7.45 9 8ZM12 8C12 8.55 11.55 9 11 9C10.45 9 10 8.55 10 8C10 7.45 10.45 7 11 7C11.55 7 12 7.45 12 8ZM6 11C6 11.55 5.55 12 5 12C4.45 12 4 11.55 4 11C4 10.45 4.45 10 5 10C5.55 10 6 10.45 6 11ZM9 11C9 11.55 8.55 12 8 12C7.45 12 7 11.55 7 11C7 10.45 7.45 10 8 10C8.55 10 9 10.45 9 11Z',
	mail: 'M13 3H3C1.9 3 1 3.9 1 5V11C1 12.1 1.9 13 3 13H13C14.1 13 15 12.1 15 11V5C15 3.9 14.1 3 13 3ZM3 4H13C13.55 4 14 4.45 14 5V5.2L8 8.43L2 5.2V5C2 4.45 2.45 4 3 4ZM13 12H3C2.45 12 2 11.55 2 11V6.34L7.76 9.44C7.84 9.48 7.92 9.5 8 9.5C8.08 9.5 8.16 9.48 8.24 9.44L14 6.34V11C14 11.55 13.55 12 13 12Z',
	ellipsis: 'M5 8C5 8.55 4.55 9 4 9C3.45 9 3 8.55 3 8C3 7.45 3.45 7 4 7C4.55 7 5 7.45 5 8ZM9 8C9 8.55 8.55 9 8 9C7.45 9 7 8.55 7 8C7 7.45 7.45 7 8 7C8.55 7 9 7.45 9 8ZM12 9C12.55 9 13 8.55 13 8C13 7.45 12.55 7 12 7C11.45 7 11 7.45 11 8C11 8.55 11.45 9 12 9Z',
	history: 'M13 8C13 5.24 10.76 3 8 3C6.36 3 4.91 3.78 4 5L6 5C6.28 5 6.5 5.22 6.5 5.5C6.5 5.78 6.28 6 6 6L3.11 6C3.1 6 3.09 6 3.09 6L3 6C2.72 6 2.5 5.78 2.5 5.5L2.5 2.5C2.5 2.22 2.72 2 3 2C3.28 2 3.5 2.22 3.5 2.5L3.5 4.03C4.6 2.79 6.21 2 8 2C11.31 2 14 4.69 14 8C14 11.31 11.31 14 8 14C4.87 14 2.3 11.6 2.02 8.54C2 8.27 2.2 8.03 2.48 8C2.75 7.98 2.99 8.18 3.02 8.46C3.25 11 5.39 13 8 13C10.76 13 13 10.76 13 8ZM7.5 5C7.78 5 8 5.22 8 5.5L8 8L9.5 8C9.78 8 10 8.22 10 8.5C10 8.78 9.78 9 9.5 9L7.5 9C7.22 9 7 8.78 7 8.5L7 5.5C7 5.22 7.22 5 7.5 5Z',
	deviceMobile: 'M7 12C6.72 12 6.5 12.22 6.5 12.5C6.5 12.78 6.72 13 7 13L9 13C9.28 13 9.5 12.78 9.5 12.5C9.5 12.22 9.28 12 9 12L7 12ZM5.75 1C4.78 1 4 1.78 4 2.75L4 13.25C4 14.22 4.78 15 5.75 15L10.25 15C11.22 15 12 14.22 12 13.25L12 2.75C12 1.78 11.22 1 10.25 1L5.75 1ZM5 2.75C5 2.34 5.34 2 5.75 2L10.25 2C10.66 2 11 2.34 11 2.75L11 13.25C11 13.66 10.66 14 10.25 14L5.75 14C5.34 14 5 13.66 5 13.25L5 2.75Z',
	deviceCamera: 'M11 8C11 9.66 9.66 11 8 11C6.34 11 5 9.66 5 8C5 6.34 6.34 5 8 5C9.66 5 11 6.34 11 8ZM10 8C10 6.9 9.1 6 8 6C6.9 6 6 6.9 6 8C6 9.1 6.9 10 8 10C9.1 10 10 9.1 10 8ZM6.62 2C6.05 2 5.53 2.32 5.28 2.83L4.69 4L4 4C2.9 4 2 4.9 2 6L2 11C2 12.1 2.9 13 4 13L12 13C13.1 13 14 12.1 14 11L14 6C14 4.9 13.1 4 12 4L11.31 4L10.72 2.83C10.47 2.32 9.95 2 9.38 2L6.62 2ZM6.17 3.28C6.26 3.11 6.43 3 6.62 3L9.38 3C9.57 3 9.74 3.11 9.83 3.28L10.55 4.72C10.64 4.89 10.81 5 11 5L12 5C12.55 5 13 5.45 13 6L13 11C13 11.55 12.55 12 12 12L4 12C3.45 12 3 11.55 3 11L3 6C3 5.45 3.45 5 4 5L5 5C5.19 5 5.36 4.89 5.45 4.72L6.17 3.28Z',
} as const;

export type CodiconName = keyof typeof codicons;

export function escapeText(text: string): string {
	return text.replace(/[<>&"']/g, ch => {
		switch (ch) {
			case '<': return '&lt;';
			case '>': return '&gt;';
			case '&': return '&amp;';
			case '"': return '&quot;';
			default: return '&#39;';
		}
	});
}

const n = (value: number) => String(Math.round(value * 100) / 100);

/** A group, optionally with classes such as an animation from {@link IllustrationBuilder}. */
export function g(classes: string | undefined, ...children: string[]): string {
	return `<g${classes ? ` class="${classes}"` : ''}>${children.join('')}</g>`;
}

/** Shows `children` only within a rectangle, such as a conversation that scrolls within the Chat view. `id` must be unique in the illustration. */
export function clipped(id: string, x: number, y: number, width: number, height: number, ...children: string[]): string {
	return `<defs><clipPath id="${id}"><rect x="${n(x)}" y="${n(y)}" width="${n(width)}" height="${n(height)}"/></clipPath></defs><g clip-path="url(#${id})">${children.join('')}</g>`;
}

export function rect(x: number, y: number, width: number, height: number, classes: string, radius = 0): string {
	return `<rect x="${n(x)}" y="${n(y)}" width="${n(width)}" height="${n(height)}"${radius ? ` rx="${n(radius)}"` : ''} class="${classes}"/>`;
}

/** A crisp 1px outline of a rectangle. */
export function outline(x: number, y: number, width: number, height: number, classes: string, radius = 0): string {
	return rect(x + 0.5, y + 0.5, width - 1, height - 1, classes, radius);
}

export function line(x1: number, y1: number, x2: number, y2: number, classes = 'divider'): string {
	return `<line x1="${n(x1)}" y1="${n(y1)}" x2="${n(x2)}" y2="${n(y2)}" class="${classes}"/>`;
}

export function path(d: string, classes: string): string {
	return `<path d="${d}" class="${classes}"/>`;
}

export function circle(cx: number, cy: number, r: number, classes: string): string {
	return `<circle cx="${n(cx)}" cy="${n(cy)}" r="${n(r)}" class="${classes}"/>`;
}

/** Placeholder text: a rounded bar. */
export function bar(x: number, y: number, width: number, classes = 'bar', height = 4): string {
	return rect(x, y, width, height, classes, height / 2);
}

/** Placeholder paragraph: one bar per width. */
export function bars(x: number, y: number, widths: readonly number[], classes = 'bar', gap = 8): string {
	return widths.map((width, index) => bar(x, y + index * gap, width, classes)).join('');
}

export function text(x: number, y: number, value: string, classes = 'label', anchor: 'start' | 'middle' | 'end' = 'start'): string {
	return `<text x="${n(x)}" y="${n(y)}" class="${classes}"${anchor !== 'start' ? ` text-anchor="${anchor}"` : ''}>${escapeText(value)}</text>`;
}

export function icon(name: CodiconName, x: number, y: number, size: number, classes = 'glyph'): string {
	return `<path d="${codicons[name]}" class="${classes}" transform="translate(${n(x)} ${n(y)}) scale(${n(size / 16)})"/>`;
}

export interface IPillOptions {
	readonly icon?: CodiconName;
	/** Additional classes, such as `accent`. */
	readonly classes?: string;
	readonly align?: 'start' | 'center' | 'end';
	readonly height?: number;
}

/**
 * A short label in a rounded box. Its width follows its (localized) text, up to `maxWidth`, after
 * which the text is truncated with an ellipsis.
 */
export function pill(x: number, y: number, maxWidth: number, label: string, options: IPillOptions = {}): string {
	const height = options.height ?? 15;
	const glyph = options.icon ? `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="${codicons[options.icon]}"/></svg>` : '';
	return `<foreignObject x="${n(x)}" y="${n(y)}" width="${n(maxWidth)}" height="${n(height)}"><div xmlns="http://www.w3.org/1999/xhtml" class="pill-row ${options.align ?? 'start'}"><span class="pill ${options.classes ?? ''}">${glyph}<span class="pill-text">${escapeText(label)}</span></span></div></foreignObject>`;
}

export interface IPillRowItem {
	readonly label: string;
	readonly icon?: CodiconName;
	/** Additional classes, such as `accent` or an animation from {@link IllustrationBuilder}. */
	readonly classes?: string;
}

/** Labels in rounded boxes next to each other, such as the buttons of a dialog. */
export function pills(x: number, y: number, maxWidth: number, items: readonly IPillRowItem[], height = 15): string {
	const content = items.map(item => `<span class="pill ${item.classes ?? ''}">${item.icon ? `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="${codicons[item.icon]}"/></svg>` : ''}<span class="pill-text">${escapeText(item.label)}</span></span>`).join('');
	return `<foreignObject x="${n(x)}" y="${n(y)}" width="${n(maxWidth)}" height="${n(height)}"><div xmlns="http://www.w3.org/1999/xhtml" class="pill-row start gap">${content}</div></foreignObject>`;
}

/** A mouse pointer whose tip is at the origin. Position it with {@link IllustrationBuilder.move}. */
export function pointer(): string {
	return path('M0 0L0 13.5L3.4 10.3L5.8 15.6L8.2 14.5L5.8 9.4L10.4 9.4Z', 'pointer');
}

/** A progress ring for work in progress. Rotate it with {@link IllustrationBuilder.spin}. */
export function progressRing(cx: number, cy: number, r: number): string {
	return circle(cx, cy, r, 'ring-track') + `<path d="M${n(cx)} ${n(cy - r)}A${n(r)} ${n(r)} 0 0 1 ${n(cx + r)} ${n(cy)}" class="ring"/>`;
}

/** A single code line in the editor: an optional change marker in the gutter, then the code. */
export function codeLine(y: number, indent: number, width: number, change?: 'added' | 'removed'): string {
	const x = EDITOR.x + 28 + indent * 10;
	return (change ? rect(EDITOR.x + 1, y - 2, EDITOR.width - 2, 8, `line-${change}`) + rect(EDITOR.x + 18, y - 2, 2, 8, change) : '')
		+ bar(EDITOR.x + 8, y, 8, 'line-number')
		+ bar(x, y, width, change === 'removed' ? 'bar removed-text' : 'bar');
}

/** The window frame, with an optional title. */
export function windowFrame(title?: string): string {
	return rect(WINDOW.x, WINDOW.y, WINDOW.width, WINDOW.height, 'canvas', 6)
		+ rect(WINDOW.x, WINDOW.y, WINDOW.width, TITLE_BAR_HEIGHT, 'title-bar', 6)
		+ rect(WINDOW.x, WINDOW.y + 6, WINDOW.width, TITLE_BAR_HEIGHT - 6, 'title-bar')
		+ line(WINDOW.x, CONTENT_TOP - 0.5, WINDOW_RIGHT, CONTENT_TOP - 0.5)
		+ (title ? text(WINDOW.x + WINDOW.width / 2, WINDOW.y + 12.5, title, 'title', 'middle') : '')
		+ [0, 1, 2].map(i => circle(WINDOW.x + 10 + i * 9, WINDOW.y + 9, 2.5, 'window-control')).join('');
}

export const TAB_WIDTH = 104;

/** The icon and label of an editor tab. */
export function tabLabel(label: string, tabIcon: CodiconName = 'file'): string {
	return icon(tabIcon, EDITOR.x + 6, CONTENT_TOP + 4, 10, 'glyph muted')
		+ pill(EDITOR.x + 18, CONTENT_TOP + 1.5, TAB_WIDTH - 22, label, { classes: 'plain' });
}

/** The editor window frame: an editor with one tab on the left, the Chat view on the right. */
export function editorWindow(label?: string, tabIcon?: CodiconName): string {
	return windowFrame()
		+ rect(EDITOR.x + 0.5, CONTENT_TOP, EDITOR.width - 0.5, TAB_HEIGHT, 'side')
		+ rect(EDITOR.x + 0.5, CONTENT_TOP, TAB_WIDTH, TAB_HEIGHT, 'canvas')
		+ (label !== undefined ? tabLabel(label, tabIcon) : '')
		+ line(EDITOR.x + TAB_WIDTH + 0.5, CONTENT_TOP, EDITOR.x + TAB_WIDTH + 0.5, CONTENT_TOP + TAB_HEIGHT)
		+ chatPanel();
}

/** The Agents window frame: the sessions list on the left, a session on the right. */
export function agentsWindow(title: string): string {
	return windowFrame(title)
		+ rect(SESSIONS.x, CONTENT_TOP, SESSIONS.width, WINDOW_BOTTOM - CONTENT_TOP - 6, 'side')
		+ rect(SESSIONS.x + 1, WINDOW_BOTTOM - 7, SESSIONS.width, 6, 'side corner', 6)
		+ line(MAIN.x - 0.5, CONTENT_TOP, MAIN.x - 0.5, WINDOW_BOTTOM);
}

/** The Chat view: a header, then messages, then the input at the bottom. */
export function chatPanel(x: number = CHAT.x, width: number = CHAT.width): string {
	return rect(x, CONTENT_TOP, width, WINDOW_BOTTOM - CONTENT_TOP - 6, 'side')
		+ rect(x, WINDOW_BOTTOM - 7, width - 1, 6, 'side corner', 6)
		+ line(x + 0.5, CONTENT_TOP, x + 0.5, WINDOW_BOTTOM)
		+ icon('copilot', x + 8, CONTENT_TOP + 5, 10, 'glyph muted')
		+ bar(x + 22, CONTENT_TOP + 8, 36, 'bar faint');
}

/** The first row of the sessions list, below its New Session button. */
export const FIRST_SESSION_ROW = CONTENT_TOP + 30;
export const SESSION_ROW_HEIGHT = 30;

/** The New Session button at the top of the sessions list. */
export function newSessionButton(): string {
	return pill(SESSIONS.x + 8, CONTENT_TOP + 7, SESSIONS.width - 16, localize('copilotPowerUser.newSession', "New Session"), { icon: 'add' });
}

/** A row of the sessions list, without its status. */
export function sessionRow(y: number, titleWidth: number, subtitleWidth: number): string {
	return bar(SESSIONS.x + 28, y + 8, titleWidth, 'bar strong') + bar(SESSIONS.x + 28, y + 17, subtitleWidth, 'bar faint');
}

/** The center of the status of a {@link sessionRow}. */
export function sessionStatusCenter(y: number): { x: number; y: number } {
	return { x: SESSIONS.x + 16, y: y + 12.5 };
}

export interface ISessionStatus {
	/** When the session starts working. */
	readonly start: number;
	/** When the session is done. */
	readonly done: number;
	/** When the session waits for the user. */
	readonly waiting?: { readonly from: number; readonly to: number };
}

/** The status of a {@link sessionRow}: working, possibly waiting for the user, then done. */
export function sessionStatus(builder: IllustrationBuilder, y: number, status: ISessionStatus): string {
	const center = sessionStatusCenter(y);
	const working = (from: number, to: number) => g(builder.showBetween(from, to, 0.15), g(builder.spin(from, to), progressRing(center.x, center.y, 4)));
	return (status.waiting
		? working(status.start, status.waiting.from)
		+ g(builder.showBetween(status.waiting.from, status.waiting.to, 0.15), circle(center.x, center.y, 4, 'accent-fill'))
		+ working(status.waiting.to, status.done)
		: working(status.start, status.done))
		+ g(builder.fadeIn(status.done, 0, 0.2), icon('check', center.x - 5, center.y - 5, 10, 'glyph added'));
}

/** The selection of a {@link sessionRow}. */
export function sessionSelection(y: number): string {
	return rect(SESSIONS.x + 4, y + 1, SESSIONS.width - 8, SESSION_ROW_HEIGHT - 4, 'selected-row', 4);
}

export const COMPOSER_HEIGHT = 30;

/** The chat input. Pass `x`/`width` for a chat that is not the Chat view. */
export function composer(x: number = CHAT.x + 8, width: number = CHAT.width - 16, y: number = WINDOW_BOTTOM - COMPOSER_HEIGHT - 8): string {
	return outline(x, y, width, COMPOSER_HEIGHT, 'raised', 4)
		+ icon('send', x + width - 16, y + COMPOSER_HEIGHT - 15, 10, 'glyph muted');
}

/** A message the user sent: a bubble with placeholder text, aligned to the right of the chat. */
export function request(right: number, y: number, widths: readonly number[]): string {
	const width = Math.max(...widths) + 16;
	const height = widths.length * 8 + 8;
	return outline(right - width, y, width, height, 'bubble', 4) + bars(right - width + 8, y + 6, widths, 'bar strong');
}

/** A message the user sent, with real (localized) text instead of placeholder bars, wrapped to up to `lines` lines. */
export function textRequest(right: number, y: number, maxWidth: number, message: string, lines: 1 | 2 | 3 | 4 = 1): string {
	return `<foreignObject x="${n(right - maxWidth)}" y="${n(y)}" width="${n(maxWidth)}" height="${n(textRequestHeight(lines))}"><div xmlns="http://www.w3.org/1999/xhtml" class="pill-row end"><span class="text-bubble${lines > 1 ? ` wrap lines-${lines}` : ''}">${escapeText(message)}</span></div></foreignObject>`;
}

/** The background that {@link typing} uncovers text on. */
export type TypingBackground = 'editor' | 'side' | 'widget';

/**
 * Uncovers what is below it from left to right, like text being typed. Draw it after the text,
 * on the same background. Text is not scaled, as {@link IllustrationBuilder.type} does with bars.
 */
export function typing(builder: IllustrationBuilder, at: number, duration: number, x: number, y: number, width: number, height: number, background: TypingBackground): string {
	const cover = builder.animate([
		{ at, style: 'transform: scaleX(1)' },
		{ at: at + duration, style: 'transform: scaleX(0)' },
	], '100% 50%', 'linear');
	return rect(x, y, width, height, `cover-${background} ${cover}`);
}

/** Real (localized) text, such as the content of a file, wrapped to up to `lines` lines. */
export function textBlock(x: number, y: number, width: number, value: string, lines: 1 | 2 | 3 | 4 = 1, classes = ''): string {
	return `<foreignObject x="${n(x)}" y="${n(y)}" width="${n(width)}" height="${n(lines * 11 + 2)}"><div xmlns="http://www.w3.org/1999/xhtml" class="text-block lines-${lines} ${classes}">${escapeText(value)}</div></foreignObject>`;
}

/** Height of a {@link textRequest} with the given number of lines. */
export function textRequestHeight(lines: number): number {
	return lines * 11 + 7;
}

/** Height of a {@link request} with the given number of lines. */
export function requestHeight(lines: number): number {
	return lines * 8 + 8;
}

export interface IMenuShowing {
	/** When the menu opens. */
	readonly from: number;
	/** When the menu closes. */
	readonly to: number;
	/** The index of the item to pick. */
	readonly highlight: number;
	/** When the item is picked. */
	readonly highlightAt: number;
}

/** A menu that opens, picks an item and closes again, once per showing. */
export function menu(builder: IllustrationBuilder, x: number, y: number, width: number, items: readonly string[], showings: readonly IMenuShowing[]): string {
	const rowHeight = 16;
	const height = items.length * rowHeight + 6;
	return showings.map(showing => g(builder.showBetween(showing.from, showing.to, 0.15),
		outline(x, y, width, height, 'raised', 4),
		...items.map((item, index) => {
			const rowY = y + 3 + index * rowHeight;
			const label = pill(x + 4, rowY + 0.5, width - 8, item, { classes: 'menu-item' });
			return index !== showing.highlight ? label : label + g(builder.fadeIn(showing.highlightAt, 0, 0.15),
				rect(x + 3, rowY, width - 6, rowHeight - 1, 'accent-fill', 3),
				pill(x + 4, rowY + 0.5, width - 8, item, { classes: 'menu-item on-accent' }),
			);
		}),
	)).join('');
}

export interface IFrame {
	/** Seconds since the start. */
	readonly at: number;
	/** CSS declarations, such as `opacity: 0`. */
	readonly style: string;
}

/**
 * Collects the markup and the animation timeline of one illustration.
 */
export class IllustrationBuilder {

	private readonly markup: string[] = [];
	private readonly rules: string[] = [];
	private animationCount = 0;

	/**
	 * @param duration The length of the animation in seconds, including a pause on the last frame.
	 */
	constructor(private readonly duration: number) { }

	add(...markup: string[]): this {
		this.markup.push(...markup);
		return this;
	}

	/**
	 * Animates an element through `frames`, holding the first frame before it and the last one after
	 * it. The last frame is the element's resting style.
	 * @returns The class to put on the animated element.
	 */
	animate(frames: readonly IFrame[], origin = 'center', easing = 'ease-in-out'): string {
		const name = `a${this.animationCount++}`;
		const sorted = [...frames].sort((a, b) => a.at - b.at);
		const first = sorted[0].style;
		const last = sorted[sorted.length - 1].style;
		const percent = (at: number) => `${n(Math.min(100, Math.max(0, at / this.duration * 100)))}%`;
		const keyframes = [`0% { ${first} }`, ...sorted.map(frame => `${percent(frame.at)} { ${frame.style} }`), `100% { ${last} }`];
		this.rules.push(
			`.${name} { ${last}; transform-box: fill-box; transform-origin: ${origin}; animation: ${name} ${this.duration}s ${easing} both; }`,
			`@keyframes ${name} { ${keyframes.join(' ')} }`
		);
		return name;
	}

	/** Shows an element at `at`, sliding it in by `dy`. */
	fadeIn(at: number, dy = 4, duration = 0.35): string {
		return this.animate([
			{ at, style: `opacity: 0; transform: translate(0px, ${dy}px)` },
			{ at: at + duration, style: 'opacity: 1; transform: translate(0px, 0px)' },
		]);
	}

	/** Shows an element from `from` until `to`. */
	showBetween(from: number, to: number, duration = 0.3): string {
		return this.animate([
			{ at: from, style: 'opacity: 0' },
			{ at: from + duration, style: 'opacity: 1' },
			{ at: to, style: 'opacity: 1' },
			{ at: to + duration, style: 'opacity: 0' },
		]);
	}

	/** Hides an element at `at`. */
	fadeOut(at: number, duration = 0.3): string {
		return this.animate([
			{ at, style: 'opacity: 1' },
			{ at: at + duration, style: 'opacity: 0' },
		]);
	}

	/** Changes the opacity of an element at `at`, such as to dim it. */
	fadeTo(at: number, opacity: number, duration = 0.4): string {
		return this.animate([
			{ at, style: 'opacity: 1' },
			{ at: at + duration, style: `opacity: ${opacity}` },
		]);
	}

	/** Grows an element from its left edge, like text being typed or streamed. */
	type(at: number, duration = 0.6): string {
		return this.animate([
			{ at, style: 'opacity: 0; transform: scaleX(0)' },
			{ at: at + 0.01, style: 'opacity: 1; transform: scaleX(0)' },
			{ at: at + duration, style: 'opacity: 1; transform: scaleX(1)' },
		], '0% 50%');
	}

	/** Briefly shrinks an element, like a button being pressed. */
	press(at: number): string {
		return this.animate([
			{ at, style: 'transform: scale(1)' },
			{ at: at + 0.12, style: 'transform: scale(0.92)' },
			{ at: at + 0.3, style: 'transform: scale(1)' },
		]);
	}

	/** Rotates an element, such as a progress ring, from `from` until `to`, `turnsPerSecond` times per second. */
	spin(from: number, to: number, turnsPerSecond = 1, startAngle = 0): string {
		const turns = Math.max(1, Math.round((to - from) * turnsPerSecond));
		return this.animate([
			{ at: from, style: `transform: rotate(${startAngle}deg)` },
			{ at: to, style: `transform: rotate(${startAngle + turns * 360}deg)` },
		], 'center', 'linear');
	}

	/** Moves an element, such as a pointer, through `[at, x, y]` positions. */
	move(positions: readonly (readonly [number, number, number])[]): string {
		return this.animate(positions.map(([at, x, y]) => ({ at, style: `transform: translate(${n(x)}px, ${n(y)}px)` })), '0 0');
	}

	/** Moves a pointer through `[at, x, y]` positions and shows it from the first one until `hideAt`. */
	pointer(positions: readonly (readonly [number, number, number])[], hideAt: number): string {
		const visibility = this.showBetween(positions[0][0], hideAt);
		return g(visibility, g(this.move(positions), pointer()));
	}

	build(): ILevelUpIllustration {
		const windowOutline = outline(WINDOW.x, WINDOW.y, WINDOW.width, WINDOW.height, 'frame', 6);
		return {
			width: WINDOW.width,
			height: WINDOW.height,
			markup: `<svg viewBox="${WINDOW.x} ${WINDOW.y} ${WINDOW.width} ${WINDOW.height}" fill="none" aria-hidden="true" focusable="false">${this.markup.join('')}${windowOutline}</svg>`,
			css: baseStyles + this.rules.join('\n'),
		};
	}
}

const baseStyles = `
svg { overflow: visible; }
.canvas { fill: var(--vscode-editor-background); }
.title-bar, .side { fill: var(--vscode-sideBar-background); }
.raised { fill: var(--vscode-editorWidget-background); stroke: var(--vscode-panel-border); stroke-width: 1px; }
.bubble { fill: var(--vscode-editorWidget-background); stroke: var(--vscode-panel-border); stroke-width: 1px; }
.frame { fill: none; stroke: var(--vscode-panel-border); stroke-width: 1px; }
.divider { stroke: var(--vscode-panel-border); stroke-width: 1px; }
.dashed { fill: none; stroke: var(--vscode-panel-border); stroke-width: 1px; stroke-dasharray: 3 2; }
.window-control { fill: var(--vscode-disabledForeground); opacity: 0.6; }
.bar { fill: var(--vscode-disabledForeground); }
.cover-editor { fill: var(--vscode-editor-background); }
.cover-side { fill: var(--vscode-sideBar-background); }
.cover-widget { fill: var(--vscode-editorWidget-background); }
.bar.strong { fill: var(--vscode-descriptionForeground); opacity: 0.8; }
.bar.faint { opacity: 0.6; }
.bar.on-accent { fill: var(--vscode-button-foreground); opacity: 0.8; }
.line-number { fill: var(--vscode-disabledForeground); opacity: 0.5; }
.glyph { fill: var(--vscode-icon-foreground); }
.glyph.muted { fill: var(--vscode-descriptionForeground); }
.glyph.accent, .accent-fill { fill: var(--vscode-button-background); }
.glyph.on-accent { fill: var(--vscode-button-foreground); }
.glyph.added { fill: var(--vscode-charts-green); }
.glyph.removed { fill: var(--vscode-charts-red); }
.accent-stroke { fill: none; stroke: var(--vscode-button-background); stroke-width: 1.5px; }
.focus-ring { fill: none; stroke: var(--vscode-focusBorder); stroke-width: 1.5px; }
.added { fill: var(--vscode-charts-green); }
.removed { fill: var(--vscode-charts-red); }
.line-added { fill: var(--vscode-charts-green); opacity: 0.14; }
.line-removed { fill: var(--vscode-charts-red); opacity: 0.14; }
.bar.removed-text { opacity: 0.5; }
.error-stroke { fill: none; stroke: var(--vscode-charts-red); stroke-width: 1.5px; }
.success-stroke { fill: none; stroke: var(--vscode-charts-green); stroke-width: 1.5px; }
.selected-row { fill: var(--vscode-list-inactiveSelectionBackground); }
.knob { fill: var(--vscode-button-foreground); }
.knob.strong { fill: var(--vscode-foreground); }
.clock-face { fill: var(--vscode-editorWidget-background); stroke: var(--vscode-panel-border); stroke-width: 1px; }
.clock-tick { stroke: var(--vscode-disabledForeground); stroke-width: 1.5px; stroke-linecap: round; }
.clock-hand { stroke: var(--vscode-foreground); stroke-width: 1.5px; stroke-linecap: round; }
.clock-hand.hour { stroke-width: 2.5px; }
.clock-hand-box { fill: none; stroke: none; }
.tree-line { fill: none; stroke: var(--vscode-disabledForeground); stroke-width: 1px; }
.ring-track { fill: none; stroke: var(--vscode-disabledForeground); stroke-width: 1.5px; opacity: 0.4; }
.ring { fill: none; stroke: var(--vscode-progressBar-background); stroke-width: 1.5px; stroke-linecap: round; }
.pointer { fill: var(--vscode-foreground); stroke: var(--vscode-editor-background); stroke-width: 1px; stroke-linejoin: round; }
.label, .title { fill: var(--vscode-foreground); font-size: 9px; }
.title { fill: var(--vscode-descriptionForeground); font-size: 8.5px; }
.muted-label { fill: var(--vscode-descriptionForeground); font-size: 8.5px; }
.pill-row { display: flex; width: 100%; height: 100%; }
.pill-row.center { justify-content: center; }
.pill-row.end { justify-content: flex-end; }
.pill-row.gap { gap: 4px; }
.pill-row.gap > .pill { flex: 0 1 auto; min-width: 0; }
.pill {
	display: inline-flex; align-items: center; gap: 3px; box-sizing: border-box; max-width: 100%; height: 100%;
	padding: 0 5px; border: 1px solid var(--vscode-panel-border); border-radius: 4px;
	background: var(--vscode-editorWidget-background); color: var(--vscode-foreground);
	font-size: 8.5px; line-height: 1; white-space: nowrap; overflow: hidden;
}
.pill > svg { flex: none; width: 9px; height: 9px; fill: currentColor; }
.pill-text { overflow: hidden; text-overflow: ellipsis; }
.text-bubble {
	box-sizing: border-box; max-width: 100%; height: 100%; padding: 0 8px; line-height: 16px;
	border: 1px solid var(--vscode-panel-border); border-radius: 4px; background: var(--vscode-editorWidget-background);
	color: var(--vscode-foreground); font-size: 8.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.text-bubble.wrap {
	display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; height: auto; max-height: 100%; padding: 3px 8px;
	line-height: 11px; white-space: normal; overflow-wrap: anywhere;
}
.text-block {
	display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 1; overflow: hidden;
	color: var(--vscode-foreground); font-size: 8.5px; line-height: 11px; overflow-wrap: anywhere;
}
.text-block.muted { color: var(--vscode-descriptionForeground); }
.text-block.strong { font-weight: 600; }
.text-block.lines-2, .text-bubble.lines-2 { -webkit-line-clamp: 2; }
.text-block.lines-3, .text-bubble.lines-3 { -webkit-line-clamp: 3; }
.text-block.lines-4, .text-bubble.lines-4 { -webkit-line-clamp: 4; }
.pill.plain { padding: 0; border-color: transparent; background: none; color: var(--vscode-descriptionForeground); }
.pill.accent { border-color: transparent; background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
.pill.selected { border-color: var(--vscode-button-background); }
.pill.added { border-color: transparent; background: none; color: var(--vscode-charts-green); padding: 0; }
.pill.muted { color: var(--vscode-descriptionForeground); }
.pill.menu-item { padding: 0 4px; border-color: transparent; background: none; color: var(--vscode-foreground); }
.pill.on-accent { color: var(--vscode-button-foreground); }

body.vscode-high-contrast .canvas, body.vscode-high-contrast .side:not(.corner), body.vscode-high-contrast .title-bar { stroke: var(--vscode-contrastBorder); stroke-width: 1px; }
body.vscode-high-contrast .raised, body.vscode-high-contrast .bubble, body.vscode-high-contrast .frame { stroke: var(--vscode-contrastBorder); }
body.vscode-high-contrast .divider { stroke: var(--vscode-contrastBorder); }
body.vscode-high-contrast .pill, body.vscode-high-contrast .text-bubble { border-color: var(--vscode-contrastBorder); }
body.vscode-high-contrast .pill.plain, body.vscode-high-contrast .pill.added, body.vscode-high-contrast .pill.menu-item { border-color: transparent; }
body.vscode-high-contrast .pill.on-accent { color: var(--vscode-editor-background); }
body.vscode-high-contrast .pill.accent { border-color: var(--vscode-contrastActiveBorder); background: var(--vscode-editor-background); color: var(--vscode-foreground); }
body.vscode-high-contrast .glyph.accent, body.vscode-high-contrast .accent-fill { fill: var(--vscode-contrastActiveBorder); }
body.vscode-high-contrast .accent-stroke { stroke: var(--vscode-contrastActiveBorder); }
body.vscode-high-contrast .selected-row { fill: none; stroke: var(--vscode-contrastActiveBorder); stroke-width: 1px; }
body.vscode-high-contrast .glyph.on-accent, body.vscode-high-contrast .knob:not(.strong) { fill: var(--vscode-editor-background); }
body.vscode-high-contrast .clock-face { stroke: var(--vscode-contrastBorder); }
body.vscode-high-contrast .bar.on-accent { fill: var(--vscode-editor-background); }
body.vscode-high-contrast .line-added, body.vscode-high-contrast .line-removed { opacity: 0; }
body.vscode-high-contrast .bar, body.vscode-high-contrast .bar.faint { opacity: 1; }
`;
