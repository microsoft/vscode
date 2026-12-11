/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { htmlAttributeEncodeValue } from '../../../../../base/common/strings.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { localize } from '../../../../../nls.js';
import type { ILevelUpIllustration } from '../../common/levelUp/illustrations/illustrationKit.js';

/** Height in pixels of the row above an illustration that holds its playback button. */
export const PLAYBACK_ROW_HEIGHT = 28;

/**
 * Renders an illustration as the HTML document of a webview, so that it follows the theme, below a
 * row of {@link PLAYBACK_ROW_HEIGHT} for its labeled playback button. Its animation plays once when it
 * comes into view. Clicking it, or its playback button, pauses, resumes or restarts it. When motion
 * is reduced, only its final frame shows. The webview posts an `ILevelUpAnimationMessage` when the user
 * changes the playback and when the animation finishes.
 */
export function renderIllustration(illustration: ILevelUpIllustration, altText: string): string {
	const nonce = generateUuid();
	const labels = {
		playing: localize('levelUp.illustration.pause', "Pause Animation"),
		paused: localize('levelUp.illustration.play', "Play Animation"),
		ended: localize('levelUp.illustration.restart', "Restart Animation"),
	};
	// Shown next to the icon. Each is part of the matching label, so that both name the button alike.
	const texts = {
		playing: localize('levelUp.illustration.pauseText', "Pause"),
		paused: localize('levelUp.illustration.playText', "Play"),
		ended: localize('levelUp.illustration.restartText', "Restart"),
	};
	const toScript = (value: object) => JSON.stringify(value).replace(/</g, '\\u003c');

	return `<!DOCTYPE html>
		<html>
			<head>
				<meta http-equiv="Content-type" content="text/html;charset=UTF-8">
				<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
				<style nonce="${nonce}">
					html, body {
						height: 100%;
						margin: 0;
						padding: 0;
						overflow: hidden;
					}
					.illustration {
						position: relative;
						box-sizing: border-box;
						width: 100%;
						padding-top: ${PLAYBACK_ROW_HEIGHT}px;
						cursor: pointer;
					}
					.stage {
						aspect-ratio: ${illustration.width} / ${illustration.height};
						overflow: hidden;
					}
					.stage > svg {
						display: block;
						width: 100%;
						height: 100%;
						font-family: var(--vscode-font-family);
						user-select: none;
					}
					.playback {
						position: absolute;
						top: 0;
						left: 0;
						display: flex;
						align-items: center;
						gap: 4px;
						box-sizing: border-box;
						height: 24px;
						padding: 4px 8px 4px 4px;
						border: none;
						border-radius: 4px;
						background: transparent;
						color: var(--vscode-foreground);
						font-family: var(--vscode-font-family);
						font-size: var(--vscode-font-size);
						line-height: 16px;
						cursor: pointer;
					}
					.playback:hover {
						background: var(--vscode-toolbar-hoverBackground);
					}
					.playback:focus-visible {
						outline: 1px solid var(--vscode-focusBorder);
						outline-offset: -1px;
					}
					.playback > svg {
						display: none;
						flex: none;
						width: 16px;
						height: 16px;
						color: var(--vscode-icon-foreground);
					}
					.playback[data-state="playing"] > .pause,
					.playback[data-state="paused"] > .play,
					.playback[data-state="ended"] > .replay {
						display: block;
					}
					body.vscode-reduce-motion * {
						animation: none !important;
						transition: none !important;
					}
					body.vscode-reduce-motion .playback {
						display: none;
					}
					body.vscode-reduce-motion .illustration {
						cursor: default;
					}
				</style>
				<style nonce="${nonce}">
					${illustration.css}
				</style>
			</head>
			<body>
				<div class="illustration">
					<div class="stage" role="img" aria-label="${htmlAttributeEncodeValue(altText)}">${illustration.markup}</div>
					<button class="playback" type="button">
						<svg class="pause" viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M4 3h3v10H4zM9 3h3v10H9z"/></svg>
						<svg class="play" viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M5 2.5v11L13.5 8z"/></svg>
						<svg class="replay" viewBox="0 0 16 16" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" d="M3.5 8a4.5 4.5 0 1 0 1.3-3.2"/><path fill="currentColor" d="M2.5 2v4.5H7z"/></svg>
						<span class="text"></span>
					</button>
				</div>
				<script nonce="${nonce}">
					(() => {
						const vscode = acquireVsCodeApi();
						const report = (action, input) => vscode.postMessage({ type: 'levelUpAnimation', action, input });
						const labels = ${toScript(labels)};
						const texts = ${toScript(texts)};
						const illustration = document.querySelector('.illustration');
						const button = document.querySelector('.playback');
						const text = button.querySelector('.text');
						let state;
						const setState = value => {
							state = value;
							button.dataset.state = value;
							button.setAttribute('aria-label', labels[value]);
							text.textContent = texts[value];
						};
						const watch = () => {
							Promise.all(document.getAnimations().map(animation => animation.finished)).then(() => {
								if (state === 'playing') {
									setState('ended');
									report('finish', 'none');
								}
							}, () => { });
						};
						// Starts once most of the illustration is visible, so that it doesn't play where no one sees it. The first
						// notification comes however little is visible, so the visible part is checked too.
						const observer = new IntersectionObserver(entries => {
							if (entries.some(entry => entry.isIntersecting && entry.intersectionRatio >= 0.5)) {
								play();
							}
						}, { threshold: 0.5 });
						const play = () => {
							observer.disconnect();
							document.getAnimations().forEach(animation => animation.play());
							setState('playing');
							watch();
						};
						// The button is in the illustration, so this also handles the button, including from the keyboard.
						illustration.addEventListener('click', event => {
							if (document.body.classList.contains('vscode-reduce-motion')) {
								return;
							}
							const input = button.contains(event.target) ? 'button' : 'illustration';
							if (state === 'playing') {
								document.getAnimations().forEach(animation => animation.pause());
								setState('paused');
								report('pause', input);
							} else if (state === 'paused') {
								play();
								report('play', input);
							} else {
								document.getAnimations().forEach(animation => animation.currentTime = 0);
								play();
								report('restart', input);
							}
						});
						document.getAnimations().forEach(animation => animation.pause());
						setState('paused');
						observer.observe(illustration);
					})();
				</script>
			</body>
		</html>`;
}
