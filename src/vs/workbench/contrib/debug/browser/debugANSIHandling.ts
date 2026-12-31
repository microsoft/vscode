/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IHighlight } from '../../../../base/browser/ui/highlightedlabel/highlightedLabel.js';
import { CharCode } from '../../../../base/common/charCode.js';
import { Color, RGBA } from '../../../../base/common/color.js';
import { Ellipsis, isHighSurrogate, isLowSurrogate } from '../../../../base/common/strings.js';
import { isDefined } from '../../../../base/common/types.js';
import { editorHoverBackground, listActiveSelectionBackground, listFocusBackground, listInactiveFocusBackground, listInactiveSelectionBackground } from '../../../../platform/theme/common/colorRegistry.js';
import { registerThemingParticipant } from '../../../../platform/theme/common/themeService.js';
import { IWorkspaceFolder } from '../../../../platform/workspace/common/workspace.js';
import { getModernSideBarBackground, PANEL_BACKGROUND, SIDE_BAR_BACKGROUND } from '../../../common/theme.js';
import { ansiColorIdentifiers } from '../../terminal/common/terminalColorRegistry.js';
import { DebugLinkHoverBehaviorTypeData, detectLinks, ILinkDetector, LinkPart } from './linkDetector.js';

/**
 * A run of text that has the same styles.
 */
interface IStyledSegment {
	readonly text: string;
	readonly cssClasses: string[];
	readonly customTextColor: RGBA | string | undefined;
	readonly customBackgroundColor: RGBA | string | undefined;
	readonly customUnderlineColor: RGBA | string | undefined;
	/** The starting index of the text in the original text, used for highlights. */
	readonly offset: number;
}

/**
 * @param text The content to stylize.
 * @param maxLineLength If set, each line shows at most this many characters, followed by an ellipsis. Escape sequences in the text that is cut off still apply.
 * @returns An {@link HTMLSpanElement} that contains the potentially stylized text.
 */
export function handleANSIOutput(text: string, linkDetector: ILinkDetector, workspaceFolder: IWorkspaceFolder | undefined, highlights: IHighlight[] | undefined, hoverBehavior: DebugLinkHoverBehaviorTypeData, maxLineLength?: number): HTMLSpanElement {

	const root: HTMLSpanElement = document.createElement('span');
	const textLength: number = text.length;

	let styleNames: string[] = [];
	let customFgColor: RGBA | string | undefined;
	let customBgColor: RGBA | string | undefined;
	let customUnderlineColor: RGBA | string | undefined;
	let colorsInverted: boolean = false;
	let currentPos: number = 0;
	let unprintedChars = 0;
	let buffer: string = '';
	let lineLength = 0;
	let lineTruncated = false;
	let nextEscape = -1;
	let nextLineBreak = -1;
	const segments: IStyledSegment[] = [];

	while (currentPos < textLength) {

		let sequenceFound: boolean = false;

		// Potentially an ANSI escape sequence.
		// See http://ascii-table.com/ansi-escape-sequences.php & https://en.wikipedia.org/wiki/ANSI_escape_code
		if (text.charCodeAt(currentPos) === 27 && text.charAt(currentPos + 1) === '[') {

			const startPos: number = currentPos;
			currentPos += 2; // Ignore 'Esc[' as it's in every sequence.

			let ansiSequence: string = '';

			while (currentPos < textLength) {
				const char: string = text.charAt(currentPos);
				ansiSequence += char;

				currentPos++;

				// Look for a known sequence terminating character.
				if (char.match(/^[ABCDHIJKfhmpsu]$/)) {
					sequenceFound = true;
					break;
				}

			}

			if (sequenceFound) {

				unprintedChars += 2 + ansiSequence.length;

				// Flush buffer with previous styles.
				addSegment(buffer, currentPos - buffer.length - unprintedChars);
				buffer = '';

				/*
				 * Certain ranges that are matched here do not contain real graphics rendition sequences. For
				 * the sake of having a simpler expression, they have been included anyway.
				 */
				if (ansiSequence.match(/^(?:[34][0-8]|9[0-7]|10[0-7]|[0-9]|2[1-5,7-9]|[34]9|5[8,9]|1[0-9])(?:;[349][0-7]|10[0-7]|[013]|[245]|[34]9)?(?:;[012]?[0-9]?[0-9])*;?m$/)) {

					const styleCodes: number[] = ansiSequence.slice(0, -1) // Remove final 'm' character.
						.split(';')										   // Separate style codes.
						.filter(elem => elem !== '')			           // Filter empty elems as '34;m' -> ['34', ''].
						.map(elem => parseInt(elem, 10));		           // Convert to numbers.

					if (styleCodes[0] === 38 || styleCodes[0] === 48 || styleCodes[0] === 58) {
						// Advanced color code - can't be combined with formatting codes like simple colors can
						// Ignores invalid colors and additional info beyond what is necessary
						const colorType = (styleCodes[0] === 38) ? 'foreground' : ((styleCodes[0] === 48) ? 'background' : 'underline');

						if (styleCodes[1] === 5) {
							set8BitColor(styleCodes, colorType);
						} else if (styleCodes[1] === 2) {
							set24BitColor(styleCodes, colorType);
						}
					} else {
						setBasicFormatters(styleCodes);
					}

				} else {
					// Unsupported sequence so simply hide it.
				}

			} else {
				currentPos = startPos;
			}
		}

		if (sequenceFound === false) {
			if (maxLineLength === undefined || keepCharacter(maxLineLength)) {
				buffer += text.charAt(currentPos);
				currentPos++;
			} else {
				currentPos = endOfDroppedText();
			}
		}
	}

	// Flush remaining text buffer if not empty.
	if (buffer) {
		addSegment(buffer, currentPos - buffer.length - unprintedChars);
	}

	appendStyledSegmentsToContainer(root, segments, linkDetector, workspaceFolder, highlights, hoverBehavior);

	return root;

	function addSegment(text: string, offset: number): void {
		if (text) {
			segments.push({ text, cssClasses: [...styleNames], customTextColor: customFgColor, customBackgroundColor: customBgColor, customUnderlineColor, offset });
		}
	}

	/**
	 * Counts the character at the current position against the length of its line.
	 * When the line reaches the limit, flushes the buffer and appends an ellipsis with the current styles.
	 * @param limit The number of characters a line may show.
	 * @returns Whether to show the character.
	 */
	function keepCharacter(limit: number): boolean {
		const charCode = text.charCodeAt(currentPos);
		if (charCode === CharCode.LineFeed) {
			lineLength = 0;
			lineTruncated = false;
			return true;
		}
		if (charCode === CharCode.CarriageReturn && text.charCodeAt(currentPos + 1) === CharCode.LineFeed) {
			return true;
		}
		if (lineTruncated) {
			return false;
		}
		if (isLowSurrogate(charCode) && currentPos > 0 && isHighSurrogate(text.charCodeAt(currentPos - 1))) {
			// The high surrogate before it counted the whole pair.
			return true;
		}
		const length = isHighSurrogate(charCode) && isLowSurrogate(text.charCodeAt(currentPos + 1)) ? 2 : 1;
		if (lineLength + length <= limit) {
			lineLength += length;
			return true;
		}

		lineTruncated = true;
		addSegment(buffer, currentPos - buffer.length - unprintedChars);
		buffer = '';
		appendStyledSegmentsToContainer(root, segments.splice(0), linkDetector, workspaceFolder, highlights, hoverBehavior);
		// Appended on its own, so that it never becomes part of a link.
		appendStylizedStringToContainer(root, Ellipsis, styleNames, linkDetector, workspaceFolder, customFgColor, customBgColor, customUnderlineColor, highlights, currentPos - unprintedChars, hoverBehavior);
		return false;
	}

	/**
	 * The text that a truncated line drops ends at the next escape character, since escape sequences
	 * still apply, or at the line break. Both positions are cached, so that the whole pass stays linear.
	 * @returns The position to continue at, after the current one.
	 */
	function endOfDroppedText(): number {
		if (nextEscape <= currentPos) {
			nextEscape = text.indexOf('\x1b', currentPos + 1);
			if (nextEscape === -1) {
				nextEscape = textLength;
			}
		}
		if (nextLineBreak <= currentPos) {
			nextLineBreak = text.indexOf('\n', currentPos + 1);
			if (nextLineBreak === -1) {
				nextLineBreak = textLength;
			} else if (nextLineBreak > currentPos + 1 && text.charCodeAt(nextLineBreak - 1) === CharCode.CarriageReturn) {
				nextLineBreak--;
			}
		}
		return Math.min(nextEscape, nextLineBreak);
	}

	/**
	 * Change the foreground or background color by clearing the current color
	 * and adding the new one.
	 * @param colorType If `'foreground'`, will change the foreground color, if
	 * 	`'background'`, will change the background color, and if `'underline'`
	 * will set the underline color.
	 * @param color Color to change to. If `undefined` or not provided,
	 * will clear current color without adding a new one.
	 */
	function changeColor(colorType: 'foreground' | 'background' | 'underline', color?: RGBA | string): void {
		if (colorType === 'foreground') {
			customFgColor = color;
		} else if (colorType === 'background') {
			customBgColor = color;
		} else if (colorType === 'underline') {
			customUnderlineColor = color;
		}
		styleNames = styleNames.filter(style => style !== `code-${colorType}-colored`);
		if (color !== undefined) {
			styleNames.push(`code-${colorType}-colored`);
		}
	}

	/**
	 * Swap foreground and background colors.  Used for color inversion.  Caller should check
	 * [] flag to make sure it is appropriate to turn ON or OFF (if it is already inverted don't call
	 */
	function reverseForegroundAndBackgroundColors(): void {
		const oldFgColor = customFgColor;
		changeColor('foreground', customBgColor);
		changeColor('background', oldFgColor);
	}

	/**
	 * Calculate and set basic ANSI formatting. Supports ON/OFF of bold, italic, underline,
	 * double underline,  crossed-out/strikethrough, overline, dim, blink, rapid blink,
	 * reverse/invert video, hidden, superscript, subscript and alternate font codes,
	 * clearing/resetting of foreground, background and underline colors,
	 * setting normal foreground and background colors, and bright foreground and
	 * background colors. Not to be used for codes containing advanced colors.
	 * Will ignore invalid codes.
	 * @param styleCodes Array of ANSI basic styling numbers, which will be
	 * applied in order. New colors and backgrounds clear old ones; new formatting
	 * does not.
	 * @see {@link https://en.wikipedia.org/wiki/ANSI_escape_code#SGR }
	 */
	function setBasicFormatters(styleCodes: number[]): void {
		for (const code of styleCodes) {
			switch (code) {
				case 0: {  // reset (everything)
					styleNames = [];
					customFgColor = undefined;
					customBgColor = undefined;
					break;
				}
				case 1: { // bold
					styleNames = styleNames.filter(style => style !== `code-bold`);
					styleNames.push('code-bold');
					break;
				}
				case 2: { // dim
					styleNames = styleNames.filter(style => style !== `code-dim`);
					styleNames.push('code-dim');
					break;
				}
				case 3: { // italic
					styleNames = styleNames.filter(style => style !== `code-italic`);
					styleNames.push('code-italic');
					break;
				}
				case 4: { // underline
					styleNames = styleNames.filter(style => (style !== `code-underline` && style !== `code-double-underline`));
					styleNames.push('code-underline');
					break;
				}
				case 5: { // blink
					styleNames = styleNames.filter(style => style !== `code-blink`);
					styleNames.push('code-blink');
					break;
				}
				case 6: { // rapid blink
					styleNames = styleNames.filter(style => style !== `code-rapid-blink`);
					styleNames.push('code-rapid-blink');
					break;
				}
				case 7: { // invert foreground and background
					if (!colorsInverted) {
						colorsInverted = true;
						reverseForegroundAndBackgroundColors();
					}
					break;
				}
				case 8: { // hidden
					styleNames = styleNames.filter(style => style !== `code-hidden`);
					styleNames.push('code-hidden');
					break;
				}
				case 9: { // strike-through/crossed-out
					styleNames = styleNames.filter(style => style !== `code-strike-through`);
					styleNames.push('code-strike-through');
					break;
				}
				case 10: { // normal default font
					styleNames = styleNames.filter(style => !style.startsWith('code-font'));
					break;
				}
				case 11: case 12: case 13: case 14: case 15: case 16: case 17: case 18: case 19: case 20: { // font codes (and 20 is 'blackletter' font code)
					styleNames = styleNames.filter(style => !style.startsWith('code-font'));
					styleNames.push(`code-font-${code - 10}`);
					break;
				}
				case 21: { // double underline
					styleNames = styleNames.filter(style => (style !== `code-underline` && style !== `code-double-underline`));
					styleNames.push('code-double-underline');
					break;
				}
				case 22: { // normal intensity (bold off and dim off)
					styleNames = styleNames.filter(style => (style !== `code-bold` && style !== `code-dim`));
					break;
				}
				case 23: { // Neither italic or blackletter (font 10)
					styleNames = styleNames.filter(style => (style !== `code-italic` && style !== `code-font-10`));
					break;
				}
				case 24: { // not underlined (Neither singly nor doubly underlined)
					styleNames = styleNames.filter(style => (style !== `code-underline` && style !== `code-double-underline`));
					break;
				}
				case 25: { // not blinking
					styleNames = styleNames.filter(style => (style !== `code-blink` && style !== `code-rapid-blink`));
					break;
				}
				case 27: { // not reversed/inverted
					if (colorsInverted) {
						colorsInverted = false;
						reverseForegroundAndBackgroundColors();
					}
					break;
				}
				case 28: { // not hidden (reveal)
					styleNames = styleNames.filter(style => style !== `code-hidden`);
					break;
				}
				case 29: { // not crossed-out
					styleNames = styleNames.filter(style => style !== `code-strike-through`);
					break;
				}
				case 53: { // overlined
					styleNames = styleNames.filter(style => style !== `code-overline`);
					styleNames.push('code-overline');
					break;
				}
				case 55: { // not overlined
					styleNames = styleNames.filter(style => style !== `code-overline`);
					break;
				}
				case 39: {  // default foreground color
					changeColor('foreground', undefined);
					break;
				}
				case 49: {  // default background color
					changeColor('background', undefined);
					break;
				}
				case 59: {  // default underline color
					changeColor('underline', undefined);
					break;
				}
				case 73: { // superscript
					styleNames = styleNames.filter(style => (style !== `code-superscript` && style !== `code-subscript`));
					styleNames.push('code-superscript');
					break;
				}
				case 74: { // subscript
					styleNames = styleNames.filter(style => (style !== `code-superscript` && style !== `code-subscript`));
					styleNames.push('code-subscript');
					break;
				}
				case 75: { // neither superscript or subscript
					styleNames = styleNames.filter(style => (style !== `code-superscript` && style !== `code-subscript`));
					break;
				}
				default: {
					setBasicColor(code);
					break;
				}
			}
		}
	}

	/**
	 * Calculate and set styling for complicated 24-bit ANSI color codes.
	 * @param styleCodes Full list of integer codes that make up the full ANSI
	 * sequence, including the two defining codes and the three RGB codes.
	 * @param colorType If `'foreground'`, will set foreground color, if
	 * `'background'`, will set background color, and if it is `'underline'`
	 * will set the underline color.
	 * @see {@link https://en.wikipedia.org/wiki/ANSI_escape_code#24-bit }
	 */
	function set24BitColor(styleCodes: number[], colorType: 'foreground' | 'background' | 'underline'): void {
		if (styleCodes.length >= 5 &&
			styleCodes[2] >= 0 && styleCodes[2] <= 255 &&
			styleCodes[3] >= 0 && styleCodes[3] <= 255 &&
			styleCodes[4] >= 0 && styleCodes[4] <= 255) {
			const customColor = new RGBA(styleCodes[2], styleCodes[3], styleCodes[4]);
			changeColor(colorType, customColor);
		}
	}

	/**
	 * Calculate and set styling for advanced 8-bit ANSI color codes.
	 * @param styleCodes Full list of integer codes that make up the ANSI
	 * sequence, including the two defining codes and the one color code.
	 * @param colorType If `'foreground'`, will set foreground color, if
	 * `'background'`, will set background color and if it is `'underline'`
	 * will set the underline color.
	 * @see {@link https://en.wikipedia.org/wiki/ANSI_escape_code#8-bit }
	 */
	function set8BitColor(styleCodes: number[], colorType: 'foreground' | 'background' | 'underline'): void {
		let colorNumber = styleCodes[2];
		const color = calcANSI8bitColor(colorNumber);

		if (color) {
			changeColor(colorType, color);
		} else if (colorNumber >= 0 && colorNumber <= 15) {
			if (colorType === 'underline') {
				// for underline colors we just decode the 0-15 color number to theme color, set and return
				const colorName = ansiColorIdentifiers[colorNumber];
				changeColor(colorType, `--vscode-debug-ansi-${colorName}`);
				return;
			}
			// Need to map to one of the four basic color ranges (30-37, 90-97, 40-47, 100-107)
			colorNumber += 30;
			if (colorNumber >= 38) {
				// Bright colors
				colorNumber += 52;
			}
			if (colorType === 'background') {
				colorNumber += 10;
			}
			setBasicColor(colorNumber);
		}
	}

	/**
	 * Calculate and set styling for basic bright and dark ANSI color codes. Uses
	 * theme colors if available. Automatically distinguishes between foreground
	 * and background colors; does not support color-clearing codes 39 and 49.
	 * @param styleCode Integer color code on one of the following ranges:
	 * [30-37, 90-97, 40-47, 100-107]. If not on one of these ranges, will do
	 * nothing.
	 */
	function setBasicColor(styleCode: number): void {
		let colorType: 'foreground' | 'background' | undefined;
		let colorIndex: number | undefined;

		if (styleCode >= 30 && styleCode <= 37) {
			colorIndex = styleCode - 30;
			colorType = 'foreground';
		} else if (styleCode >= 90 && styleCode <= 97) {
			colorIndex = (styleCode - 90) + 8; // High-intensity (bright)
			colorType = 'foreground';
		} else if (styleCode >= 40 && styleCode <= 47) {
			colorIndex = styleCode - 40;
			colorType = 'background';
		} else if (styleCode >= 100 && styleCode <= 107) {
			colorIndex = (styleCode - 100) + 8; // High-intensity (bright)
			colorType = 'background';
		}

		if (colorIndex !== undefined && colorType) {
			const colorName = ansiColorIdentifiers[colorIndex];
			changeColor(colorType, `--vscode-debug-ansi-${colorName.replaceAll('.', '-')}`);
		}
	}
}

/**
 * @param root The {@link HTMLElement} to append the content to.
 * @param stringContent The text content to be appended.
 * @param cssClasses The list of CSS styles to apply to the text content.
 * @param linkDetector The {@link ILinkDetector} responsible for generating links from {@param stringContent}.
 * @param customTextColor If provided, will apply custom color with inline style.
 * @param customBackgroundColor If provided, will apply custom backgroundColor with inline style.
 * @param customUnderlineColor If provided, will apply custom textDecorationColor with inline style.
 * @param highlights The ranges to highlight.
 * @param offset The starting index of the stringContent in the original text.
 * @param hoverBehavior hover behavior with disposable store for managing event listeners.
 */
export function appendStylizedStringToContainer(
	root: HTMLElement,
	stringContent: string,
	cssClasses: string[],
	linkDetector: ILinkDetector,
	workspaceFolder: IWorkspaceFolder | undefined,
	customTextColor: RGBA | string | undefined,
	customBackgroundColor: RGBA | string | undefined,
	customUnderlineColor: RGBA | string | undefined,
	highlights: IHighlight[] | undefined,
	offset: number,
	hoverBehavior: DebugLinkHoverBehaviorTypeData,
): void {
	if (!root || !stringContent) {
		return;
	}

	const container = linkDetector.linkify(
		stringContent,
		hoverBehavior,
		true,
		workspaceFolder,
		undefined,
		highlights?.map(h => ({ start: h.start - offset, end: h.end - offset, extraClasses: h.extraClasses })),
	);

	applyStyles(container, cssClasses, customTextColor, customBackgroundColor, customUnderlineColor);
	root.appendChild(container);
}

/**
 * Appends the styled segments to the container. Links are detected across
 * segments, so a link whose parts have different styles, such as a URL with a
 * bold port, is still a single link.
 */
function appendStyledSegmentsToContainer(
	root: HTMLElement,
	segments: IStyledSegment[],
	linkDetector: ILinkDetector,
	workspaceFolder: IWorkspaceFolder | undefined,
	highlights: IHighlight[] | undefined,
	hoverBehavior: DebugLinkHoverBehaviorTypeData,
): void {
	const starts: number[] = [];
	let length = 0;
	for (const segment of segments) {
		starts.push(length);
		length += segment.text.length;
	}

	let segmentIndex = 0;
	const forEachPart = (start: number, end: number, callback: (segment: IStyledSegment, text: string, offset: number) => void) => {
		while (segmentIndex < segments.length && starts[segmentIndex] + segments[segmentIndex].text.length <= start) {
			segmentIndex++;
		}
		for (let i = segmentIndex; i < segments.length && starts[i] < end; i++) {
			const segment = segments[i];
			const partStart = Math.max(start, starts[i]) - starts[i];
			const partEnd = Math.min(end, starts[i] + segment.text.length) - starts[i];
			if (partStart < partEnd) {
				callback(segment, segment.text.substring(partStart, partEnd), segment.offset + partStart);
			}
			if (starts[i] + segment.text.length <= end) {
				segmentIndex = i + 1;
			} else {
				break;
			}
		}
	};

	const appendRange = (start: number, end: number) => {
		forEachPart(start, end, (segment, text, offset) => {
			appendStylizedStringToContainer(root, text, segment.cssClasses, linkDetector, workspaceFolder, segment.customTextColor, segment.customBackgroundColor, segment.customUnderlineColor, highlights, offset, hoverBehavior);
		});
	};

	const text = segments.map(segment => segment.text).join('');
	// Paths may contain spaces, so a link only continues across a style change that is not next to whitespace,
	// otherwise `\x1b[1m/foo/bar.js\x1b[0m (5 s)` would link `/foo/bar.js (5 s)`.
	let boundaryIndex = 0;
	const crossesSegments = (start: number, end: number) => {
		while (boundaryIndex < starts.length && starts[boundaryIndex] <= start) {
			boundaryIndex++;
		}
		let crossed = false;
		while (boundaryIndex < starts.length && starts[boundaryIndex] < end) {
			crossed = true;
			const segmentStart = starts[boundaryIndex++];
			if (/\s/.test(text.substring(segmentStart - 1, segmentStart + 1))) {
				return false;
			}
		}
		return crossed;
	};
	const trimPathPunctuation = (value: string) => {
		const balance = { parentheses: 0, brackets: 0, braces: 0 };
		for (const character of value) {
			switch (character) {
				case '(':
					balance.parentheses++;
					break;
				case ')':
					balance.parentheses--;
					break;
				case '[':
					balance.brackets++;
					break;
				case ']':
					balance.brackets--;
					break;
				case '{':
					balance.braces++;
					break;
				case '}':
					balance.braces--;
					break;
			}
		}

		let end = value.length;
		while (end > 0 && (
			(value[end - 1] === ')' && balance.parentheses < 0) ||
			(value[end - 1] === ']' && balance.brackets < 0) ||
			(value[end - 1] === '}' && balance.braces < 0)
		)) {
			switch (value[--end]) {
				case ')': balance.parentheses++; break;
				case ']': balance.brackets++; break;
				case '}': balance.braces++; break;
			}
		}
		return value.substring(0, end);
	};
	const links: LinkPart[] = [];
	if (segments.length > 1) {
		// Detect links one line at a time, so that a path is never joined with
		// the text on the next line.
		for (const line of text.matchAll(/[^\r\n]+/g)) {
			for (const part of detectLinks(line[0])) {
				const index = line.index + part.index;
				const value = part.kind === 'path' ? trimPathPunctuation(part.value) : part.value;
				if (part.kind !== 'text' && crossesSegments(index, index + value.length)) {
					links.push({ ...part, value, index });
				}
			}
		}
	}

	let rendered = 0;
	for (const link of links) {
		const linkEnd = link.index + link.value.length;
		appendRange(rendered, link.index);
		rendered = linkEnd;

		const container = linkDetector.linkify(link.value, hoverBehavior, false, workspaceFolder);
		const anchor = container.firstElementChild;
		if (container.childNodes.length !== 1 || !anchor || anchor.tagName !== 'A' || anchor.textContent !== link.value) {
			// Not linkified on its own, render the parts as before.
			appendRange(link.index, linkEnd);
			continue;
		}

		// Keep the styles of the parts inside the link.
		anchor.textContent = '';
		forEachPart(link.index, linkEnd, (segment, text, offset) => {
			const span = document.createElement('span');
			applyStyles(span, segment.cssClasses, segment.customTextColor, segment.customBackgroundColor, segment.customUnderlineColor);
			appendHighlightedText(span, text, offset, highlights);
			anchor.appendChild(span);
		});
		root.appendChild(container);
	}
	appendRange(rendered, length);
}

function appendHighlightedText(container: HTMLElement, text: string, offset: number, highlights: IHighlight[] | undefined): void {
	let position = 0;
	for (const highlight of highlights || []) {
		const start = Math.max(highlight.start - offset, position);
		const end = Math.min(highlight.end - offset, text.length);
		if (start >= end) {
			continue;
		}
		if (start > position) {
			container.append(text.substring(position, start));
		}
		const highlightSpan = document.createElement('span');
		highlightSpan.classList.add('highlight');
		if (highlight.extraClasses) {
			highlightSpan.classList.add(...highlight.extraClasses);
		}
		highlightSpan.textContent = text.substring(start, end);
		container.appendChild(highlightSpan);
		position = end;
	}
	if (position < text.length) {
		container.append(text.substring(position));
	}
}

function applyStyles(
	container: HTMLElement,
	cssClasses: string[],
	customTextColor: RGBA | string | undefined,
	customBackgroundColor: RGBA | string | undefined,
	customUnderlineColor: RGBA | string | undefined,
): void {
	container.className = cssClasses.join(' ');
	if (customTextColor) {
		container.style.color =
			typeof customTextColor === 'string' ? `var(${customTextColor})` : Color.Format.CSS.formatRGB(new Color(customTextColor));
	}
	if (customBackgroundColor) {
		container.style.backgroundColor =
			typeof customBackgroundColor === 'string' ? `var(${customBackgroundColor})` : Color.Format.CSS.formatRGB(new Color(customBackgroundColor));
	}
	if (customUnderlineColor) {
		container.style.textDecorationColor =
			typeof customUnderlineColor === 'string' ? `var(${customUnderlineColor})` : Color.Format.CSS.formatRGB(new Color(customUnderlineColor));
	}
}

/**
 * Calculate the color from the color set defined in the ANSI 8-bit standard.
 * Standard and high intensity colors are not defined in the standard as specific
 * colors, so these and invalid colors return `undefined`.
 * @see {@link https://en.wikipedia.org/wiki/ANSI_escape_code#8-bit } for info.
 * @param colorNumber The number (ranging from 16 to 255) referring to the color
 * desired.
 */
export function calcANSI8bitColor(colorNumber: number): RGBA | undefined {
	if (colorNumber % 1 !== 0) {
		// Should be integer
		return;
	} if (colorNumber >= 16 && colorNumber <= 231) {
		// Converts to one of 216 RGB colors
		colorNumber -= 16;

		let blue: number = colorNumber % 6;
		colorNumber = (colorNumber - blue) / 6;
		let green: number = colorNumber % 6;
		colorNumber = (colorNumber - green) / 6;
		let red: number = colorNumber;

		// red, green, blue now range on [0, 5], need to map to [0,255]
		const convFactor: number = 255 / 5;
		blue = Math.round(blue * convFactor);
		green = Math.round(green * convFactor);
		red = Math.round(red * convFactor);

		return new RGBA(red, green, blue);
	} else if (colorNumber >= 232 && colorNumber <= 255) {
		// Converts to a grayscale value
		colorNumber -= 232;
		const colorLevel: number = Math.round(colorNumber / 23 * 255);
		return new RGBA(colorLevel, colorLevel, colorLevel);
	} else {
		return;
	}
}

registerThemingParticipant((theme, collector) => {
	const areas = [
		{ selector: '.monaco-workbench .sidebar, .monaco-workbench .auxiliarybar', bg: theme.getColor(SIDE_BAR_BACKGROUND) },
		{ selector: '.monaco-workbench .panel', bg: theme.getColor(PANEL_BACKGROUND) },
		{ selector: '.monaco-workbench .monaco-list-row.selected', bg: theme.getColor(listInactiveSelectionBackground) },
		{ selector: '.monaco-workbench .monaco-list-row.focused', bg: theme.getColor(listInactiveFocusBackground) },
		{ selector: '.monaco-workbench .monaco-list:focus .monaco-list-row.focused', bg: theme.getColor(listFocusBackground) },
		{ selector: '.monaco-workbench .monaco-list:focus .monaco-list-row.selected', bg: theme.getColor(listActiveSelectionBackground) },
		{ selector: '.debug-hover-widget', bg: theme.getColor(editorHoverBackground) },
	];
	const modernSideBarBackground = getModernSideBarBackground(theme);
	if (modernSideBarBackground) {
		areas.splice(1, 0, { selector: '.monaco-workbench.modern-ui :is(.sidebar, .auxiliarybar)', bg: modernSideBarBackground });
	}

	for (const { selector, bg } of areas) {
		const content = ansiColorIdentifiers
			.map(color => {
				const actual = theme.getColor(color);
				if (!actual) { return undefined; }
				// this uses the default contrast ratio of 4 (from the terminal),
				// we may want to make this configurable in the future, but this is
				// good to keep things sane to start with.
				return `--vscode-debug-ansi-${color.replaceAll('.', '-')}:${bg ? bg.ensureConstrast(actual, 4) : actual}`;
			})
			.filter(isDefined);

		collector.addRule(`${selector} { ${content.join(';')} }`);
	}
});
