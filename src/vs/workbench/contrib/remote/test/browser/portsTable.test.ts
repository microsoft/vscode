/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Codicon } from '../../../../../base/common/codicons.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { MenuService } from '../../../../../platform/actions/common/menuService.js';
import { IMenuService, MenuId, MenuRegistry } from '../../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { IPortsTableCell, IPortsTableCellTemplateData, PortsTableCellRenderer } from '../../browser/portsTable.js';

interface ITestPort {
	readonly port: number;
	readonly closeable: boolean;
}

suite('PortsTableCellRenderer', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('shows the inline actions that apply to each row, and runs them with that row', () => {
		const menuId = new MenuId('PortsTableTestInline');
		const commandId = 'portsTableTest.stop';
		store.add(MenuRegistry.appendMenuItem(menuId, {
			command: { id: commandId, title: 'Stop', icon: Codicon.close },
			when: ContextKeyExpr.equals('portsTableTest.closeable', true),
		}));

		const executed: unknown[][] = [];
		const instantiationService = workbenchInstantiationService({
			contextKeyService: () => store.add(new ContextKeyService(new TestConfigurationService())),
		}, store);
		instantiationService.stub(ICommandService, {
			executeCommand: async (id: string, ...args: unknown[]) => { executed.push([id, ...args]); return undefined; },
		});
		instantiationService.stub(IMenuService, store.add(instantiationService.createInstance(MenuService)));

		const renderer = instantiationService.createInstance(PortsTableCellRenderer<ITestPort>, {
			getContextKeys: row => [['portsTableTest.closeable', row.closeable]],
			getActionContext: row => ({ port: row.port }),
		});
		const template = renderer.renderTemplate(document.createElement('div'));
		store.add({ dispose: () => renderer.disposeTemplate(template) });

		const cell = (row: ITestPort): IPortsTableCell<ITestPort> => ({ row, label: `http://localhost:${row.port}`, tooltip: '', menuId, link: true });
		const describe = (data: IPortsTableCellTemplateData) => ({
			label: data.label.element.textContent,
			link: data.label.element.classList.contains('ports-view-actionbar-cell-localaddress'),
			actions: data.actionBar.viewItems.length,
		});

		renderer.renderElement(cell({ port: 3000, closeable: true }), 0, template);
		const closeable = describe(template);
		template.container.querySelector<HTMLElement>('.action-item')?.click();

		renderer.renderElement(cell({ port: 5173, closeable: false }), 1, template);
		const notCloseable = describe(template);

		assert.deepStrictEqual({ closeable, notCloseable, executed }, {
			closeable: { label: 'http://localhost:3000', link: true, actions: 1 },
			notCloseable: { label: 'http://localhost:5173', link: true, actions: 0 },
			executed: [[commandId, { port: 3000 }]],
		});
	});
});
