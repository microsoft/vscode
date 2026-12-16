/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { equals } from '../../../../base/common/objects.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { autorun, IObservable, observableValue } from '../../../../base/common/observable.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { INativeHostService } from '../../../../platform/native/common/native.js';
import { IPoint } from '../../../../platform/window/common/window.js';
import { IWindowStack } from '../../../../platform/window/common/windowStacks.js';
import { HasEditorLayoutContext, InWindowStackContext, IWindowStackService } from '../common/windowStack.js';

export class NativeWindowStackService extends Disposable implements IWindowStackService {

	declare readonly _serviceBrand: undefined;

	private readonly _stack = observableValue<IWindowStack | undefined>(this, undefined);
	readonly stack: IObservable<IWindowStack | undefined> = this._stack;

	private updateRequest = 0;

	constructor(
		@INativeHostService private readonly nativeHostService: INativeHostService,
		@IContextKeyService contextKeyService: IContextKeyService,
	) {
		super();

		const inStack = InWindowStackContext.bindTo(contextKeyService);
		const hasEditorLayout = HasEditorLayoutContext.bindTo(contextKeyService);
		this._register(autorun(reader => {
			const stack = this.stack.read(reader);
			inStack.set(!!stack);
			hasEditorLayout.set(stack?.editorLayoutWindowId !== undefined);
		}));
		this._register(this.nativeHostService.onDidChangeWindowStacks(() => this.update()));
		this.update();
	}

	private async update(): Promise<void> {
		const request = ++this.updateRequest;
		const stack = await this.nativeHostService.getWindowStack();

		// Only the latest request applies, so that a slower earlier answer cannot replace it
		if (request === this.updateRequest && !equals(stack, this._stack.get())) {
			this._stack.set(stack, undefined);
		}
	}

	async reveal(windowId: number): Promise<void> {
		await this.nativeHostService.revealWindowInStack(windowId);
	}

	async showAgents(): Promise<void> {
		const agents = this._stack.get()?.agents;
		if (!agents) {
			await this.nativeHostService.openAgentsWindow();
		} else if (agents.inStack) {
			await this.nativeHostService.revealWindowInStack(agents.windowId);
		} else {
			await this.nativeHostService.moveWindowToStack(agents.windowId);
		}
	}

	async moveToNewWindow(windowId: number, position?: IPoint): Promise<void> {
		await this.nativeHostService.moveWindowToNewStack(windowId, position);
	}

	async moveHere(windowId: number, index?: number): Promise<void> {
		await this.nativeHostService.moveWindowToStack(windowId, index);
	}

	async close(windowId: number): Promise<void> {
		await this.nativeHostService.revealWindowInStack(windowId);
		await this.nativeHostService.closeWindow({ targetWindowId: windowId });
	}
}

registerSingleton(IWindowStackService, NativeWindowStackService, InstantiationType.Delayed);
