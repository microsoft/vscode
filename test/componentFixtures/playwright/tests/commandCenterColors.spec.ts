/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { expect, test } from '@playwright/test';
import { fileURLToPath } from 'url';

test('Command Center label and search icon follow the window foreground on hover', async ({ page }) => {
	await page.setContent(`
		<div class="monaco-workbench" style="
			--vscode-titleBar-inactiveForeground: #112233;
			--vscode-commandCenter-foreground: #223344;
			--vscode-commandCenter-inactiveForeground: #445566;
			--vscode-commandCenter-activeForeground: #667788;
			--vscode-commandCenter-activeBackground: #334455;
		">
			<div class="part titlebar" style="height: 35px">
				<div class="titlebar-container has-center">
					<div class="titlebar-center">
						<div class="window-title">
							<div class="command-center">
								<div class="action-item command-center-center">
									<div class="action-item command-center-quick-pick">
										<span class="search-icon codicon codicon-search"></span>
										<span class="search-label">Search</span>
									</div>
								</div>
							</div>
						</div>
					</div>
				</div>
			</div>
		</div>
	`);
	await page.addStyleTag({ path: fileURLToPath(new URL('../../../../src/vs/workbench/browser/parts/titlebar/media/titlebarpart.css', import.meta.url)) });

	const titlebar = page.locator('.part.titlebar');
	const center = titlebar.locator('.command-center-center');
	const label = center.locator('.search-label');
	const icon = center.locator('.search-icon');

	await center.hover();
	await expect(label).toHaveCSS('color', 'rgb(102, 119, 136)');
	await expect(icon).toHaveCSS('color', 'rgb(102, 119, 136)');

	await page.mouse.move(0, 0);
	await titlebar.evaluate(element => element.classList.add('inactive'));
	await center.hover();
	await expect(center).toHaveCSS('background-color', 'rgb(51, 68, 85)');
	await expect(label).toHaveCSS('color', 'rgb(68, 85, 102)');
	await expect(icon).toHaveCSS('color', 'rgb(68, 85, 102)');
});
