/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isHTMLElement } from '../../../../base/browser/dom.js';
import { StandardMouseEvent } from '../../../../base/browser/mouseEvent.js';
import { ActionRunner, IAction } from '../../../../base/common/actions.js';
import { asArray } from '../../../../base/common/arrays.js';
import { dispose, IDisposable } from '../../../../base/common/lifecycle.js';
import { MarshalledId } from '../../../../base/common/marshallingIds.js';
import { SingleOrMany } from '../../../../base/common/types.js';
import { getFlatContextMenuActions } from '../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { IMenu } from '../../../../platform/actions/common/actions.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { ITerminalInstance } from './terminal.js';
import { ISerializedTerminalInstanceContext, TerminalCommandId } from '../common/terminal.js';

/**
 * A context that is passed to actions as arguments to represent the terminal instance(s) being
 * acted upon.
 */
export class InstanceContext {
	readonly instanceId: number;

	constructor(instance: ITerminalInstance) {
		// Only store the instance to avoid contexts holding on to disposed instances.
		this.instanceId = instance.instanceId;
	}

	toJSON(): ISerializedTerminalInstanceContext {
		return {
			$mid: MarshalledId.TerminalContext,
			instanceId: this.instanceId
		};
	}
}

export class TerminalContextActionRunner extends ActionRunner {

	// eslint-disable-next-line ts-eslint-js/naming-convention
	protected override async runAction(action: IAction, context?: SingleOrMany<InstanceContext>): Promise<void> {
		if (Array.isArray(context) && context.every(e => e instanceof InstanceContext)) {
			// arg1: The (first) focused instance
			// arg2: All selected instances
			await action.run(context?.[0], context);
			return;
		}
		return super.runAction(action, context);
	}
}

const appearanceCommandIds: ReadonlySet<string> = new Set([TerminalCommandId.ChangeColorActiveTab, TerminalCommandId.ChangeColor, TerminalCommandId.ChangeIconActiveTab, TerminalCommandId.ChangeIcon, TerminalCommandId.RenameActiveTab, TerminalCommandId.Rename]);

/**
 * Replaces the adjacent Change Color... and Change Icon... items of a terminal tab or terminal editor tab context menu
 * with the appearance items of {@link ITerminalAppearanceCustomization}: one Appearance item, or Change Color and
 * Change Icon.
 */
export function withTerminalAppearanceActions(actions: readonly IAction[], appearanceItems: readonly IAction[]): IAction[] {
	const result: IAction[] = [];
	let replaced = false;
	for (const action of actions) {
		if (!appearanceCommandIds.has(action.id)) {
			result.push(action);
		} else if (!replaced) {
			replaced = true;
			result.push(...appearanceItems);
		}
	}
	return result;
}

/**
 * @param anchor The mouse event that requested the menu, or the element to show the menu at.
 * @param appearanceActions The appearance items to show in place of the Change Color... and Change Icon... items. They
 * are disposed when the menu hides.
 */
export function openContextMenu(targetWindow: Window, anchor: MouseEvent | HTMLElement, contextInstances: SingleOrMany<ITerminalInstance> | undefined, menu: IMenu, contextMenuService: IContextMenuService, extraActions?: IAction[], appearanceActions?: readonly (IAction & IDisposable)[]): void {
	const menuAnchor = isHTMLElement(anchor) ? anchor : new StandardMouseEvent(targetWindow, anchor);

	const menuActions = getFlatContextMenuActions(menu.getActions({ shouldForwardArgs: true }));
	const actions = appearanceActions ? withTerminalAppearanceActions(menuActions, appearanceActions) : menuActions;

	if (extraActions) {
		actions.push(...extraActions);
	}

	const context: InstanceContext[] = contextInstances ? asArray(contextInstances).map(e => new InstanceContext(e)) : [];

	const actionRunner = new TerminalContextActionRunner();
	contextMenuService.showContextMenu({
		actionRunner,
		getAnchor: () => menuAnchor,
		getActions: () => actions,
		getActionsContext: () => context,
		onHide: () => {
			actionRunner.dispose();
			dispose(appearanceActions ?? []);
		}
	});
}
