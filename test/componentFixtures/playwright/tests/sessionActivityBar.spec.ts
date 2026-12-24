/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { expect, Locator, test } from '@playwright/test';
import { openFixture } from './utils.js';

async function highlight(action: Locator) {
	return action.evaluate(element => {
		const label = getComputedStyle(element);
		const background = getComputedStyle(element, '::after');
		return {
			foreground: label.color,
			background: background.backgroundColor,
			outlineStyle: background.outlineStyle,
			outlineColor: background.outlineColor,
		};
	});
}

for (const theme of ['Light2026', 'Dark', 'DarkHighContrast', 'LightHighContrast']) {
	test(`docked activity bar hover uses the toolbar palette in ${theme}`, async ({ page }) => {
		await openFixture(page, `sessions/sessionActivityBar/sessionActivityBar/ChatWindowColumn/${theme}`, '.session-activity-bar:not(.floating)');
		const action = page.locator('.session-activity-bar:not(.floating) .action-label[aria-label^="Files"]');
		const palette = await action.evaluate(element => {
			const probe = document.createElement('span');
			probe.style.color = 'var(--vscode-icon-foreground)';
			probe.style.backgroundColor = 'var(--vscode-toolbar-hoverBackground, transparent)';
			probe.style.borderColor = 'var(--vscode-contrastActiveBorder, transparent)';
			element.parentElement!.appendChild(probe);
			const style = getComputedStyle(probe);
			const colors = { foreground: style.color, background: style.backgroundColor, contrast: style.borderTopColor };
			probe.remove();
			return colors;
		});

		await action.hover();
		expect(await action.evaluate(element => element.matches(':hover'))).toBe(true);
		const hovered = await highlight(action);
		expect(hovered.foreground).toBe(palette.foreground);
		if (theme.endsWith('HighContrast')) {
			expect(hovered).toMatchObject({ background: 'rgba(0, 0, 0, 0)', outlineStyle: 'dashed', outlineColor: palette.contrast });
		} else {
			expect(hovered.background).toBe(palette.background);
			expect(hovered.background).not.toBe('rgba(0, 0, 0, 0)');
		}

		await page.mouse.move(0, 0);
		await page.keyboard.press('Tab');
		await action.focus();
		const focus = await action.evaluate(element => {
			const style = getComputedStyle(element);
			return { documentFocused: document.hasFocus(), visible: element.matches(':focus-visible'), style: style.outlineStyle, color: style.outlineColor, width: style.outlineWidth };
		});
		expect(focus).toMatchObject({ documentFocused: true, visible: true, style: 'solid' });
		expect(focus.width).not.toBe('0px');
		await action.hover();
		expect(await action.evaluate(element => {
			const style = getComputedStyle(element);
			return { style: style.outlineStyle, color: style.outlineColor, width: style.outlineWidth };
		})).toEqual({ style: focus.style, color: focus.color, width: focus.width });
	});

	test(`hover preserves checked activity bar styling in ${theme}`, async ({ page }) => {
		await openFixture(page, `sessions/sessionActivityBar/sessionActivityBar/ChatWindowColumnChecked/${theme}`, '.session-activity-bar:not(.floating)');
		const action = page.locator('.session-activity-bar:not(.floating) .action-label.checked[aria-label^="Open Pull Request"]');
		await page.mouse.move(0, 0);
		const selected = await highlight(action);
		await action.hover();
		expect(await highlight(action)).toEqual(selected);
		if (theme.endsWith('HighContrast')) {
			expect(selected.outlineStyle).toBe('solid');
		}
	});
}

test('open submenu keeps its styling when the pointer leaves its anchor', async ({ page }) => {
	await openFixture(page, 'sessions/sessionActivityBar/sessionActivityBar/ChatWindowColumn/Light2026', '.session-activity-bar:not(.floating)');
	const anchor = page.locator('.session-activity-bar:not(.floating) .action-label[aria-label^="Canvas"]');
	await anchor.hover();
	await expect(anchor).toHaveAttribute('aria-expanded', 'true');
	const openWhileHovered = await highlight(anchor);

	await page.locator('.fixture-context-view .monaco-menu .action-label').first().hover();
	await expect(anchor).toHaveAttribute('aria-expanded', 'true');
	expect(await anchor.evaluate(element => element.matches(':hover'))).toBe(false);
	expect(await highlight(anchor)).toEqual(openWhileHovered);
});

test('floating activity bar keeps its inherited hover foreground', async ({ page }) => {
	await openFixture(page, 'sessions/sessionActivityBar/sessionActivityBar/WorkspaceChat/Dark', '.session-activity-bar.floating');
	const bar = page.locator('.session-activity-bar.floating');
	const action = bar.locator('.action-label[aria-label^="Files"]');
	await bar.evaluate(element => {
		element.style.color = 'rgb(12, 34, 56)';
		element.style.setProperty('--vscode-icon-foreground', 'rgb(65, 87, 109)');
	});

	await action.hover();
	expect(await action.evaluate(element => getComputedStyle(element).color)).toBe('rgb(12, 34, 56)');
});

test('docked activity bar follows toolbar color customizations and restores them', async ({ page }) => {
	await openFixture(page, 'sessions/sessionActivityBar/sessionActivityBar/ChatWindowColumn/Light2026', '.session-activity-bar:not(.floating)');
	const bar = page.locator('.session-activity-bar:not(.floating)');
	const action = bar.locator('.action-label[aria-label^="Files"]');
	await action.hover();
	const initial = await highlight(action);

	await bar.evaluate(element => {
		element.style.setProperty('--vscode-toolbar-hoverBackground', 'rgb(12, 34, 56)');
		element.style.setProperty('--vscode-toolbar-hoverOutline', 'rgb(78, 90, 12)');
		element.style.setProperty('--vscode-icon-foreground', 'rgb(34, 56, 78)');
		element.style.setProperty('--vscode-modernActivityBarItem-hoverBackground', 'rgb(101, 102, 103)');
		element.style.setProperty('--vscode-modernActivityBarItem-hoverForeground', 'rgb(104, 105, 106)');
	});
	expect(await highlight(action)).toEqual({
		foreground: 'rgb(34, 56, 78)',
		background: 'rgb(12, 34, 56)',
		outlineStyle: 'dashed',
		outlineColor: 'rgb(78, 90, 12)',
	});

	await bar.evaluate(element => element.classList.add('custom-hover-colors'));
	expect(await highlight(action)).toEqual({
		foreground: 'rgb(104, 105, 106)',
		background: 'rgb(101, 102, 103)',
		outlineStyle: 'dashed',
		outlineColor: 'rgb(78, 90, 12)',
	});

	await bar.evaluate(element => {
		element.classList.remove('custom-hover-colors');
		for (const property of ['--vscode-toolbar-hoverBackground', '--vscode-toolbar-hoverOutline', '--vscode-icon-foreground', '--vscode-modernActivityBarItem-hoverBackground', '--vscode-modernActivityBarItem-hoverForeground']) {
			element.style.removeProperty(property);
		}
	});
	expect(await highlight(action)).toEqual(initial);
});
