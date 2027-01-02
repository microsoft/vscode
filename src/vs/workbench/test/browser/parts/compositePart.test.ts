/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Dimension } from '../../../../base/browser/dom.js';
import { IBoundarySashes } from '../../../../base/browser/ui/sash/sash.js';
import { IAction, toAction } from '../../../../base/common/actions.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IConstructorSignature, IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { MockKeybindingService } from '../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { TestNotificationService } from '../../../../platform/notification/test/common/testNotificationService.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { Composite, CompositeDescriptor, CompositeRegistry } from '../../../browser/composite.js';
import { CompositePart } from '../../../browser/parts/compositePart.js';
import { NullHoverService } from '../../../../platform/hover/test/browser/nullHoverService.js';
import { TestLayoutService, workbenchInstantiationService } from '../workbenchTestServices.js';

class TestComposite extends Composite {

	static readonly ID = 'testComposite';

	constructor(
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
	) {
		super(TestComposite.ID, telemetryService, themeService, storageService);
	}

	readonly actionReads: string[] = [];
	readonly actions: IAction[] = [];
	private title = 'Creating';

	override create(parent: HTMLElement): void {
		super.create(parent);
		this.updateTitleArea();
		this.title = 'Ready';
	}

	override getTitle() { return this.title; }

	override getActions() {
		this.actionReads.push(this.title);
		return this.actions;
	}

	rename(title: string): void {
		this.title = title;
		this.updateTitleArea();
	}

	layout(_dimension: Dimension): void { }
	setBoundarySashes(_sashes: IBoundarySashes): void { }
}

class TestCompositeDescriptor extends CompositeDescriptor<TestComposite> {

	constructor() {
		super(TestComposite as IConstructorSignature<TestComposite>, TestComposite.ID, 'Test Composite');
	}
}

class TestCompositeRegistry extends CompositeRegistry<TestComposite> {

	register(descriptor: CompositeDescriptor<TestComposite>): void {
		this.registerComposite(descriptor);
	}
}

class TestCompositePart extends CompositePart<TestComposite> {

	readonly minimumWidth = 0;
	readonly maximumWidth = Number.POSITIVE_INFINITY;
	readonly minimumHeight = 0;
	readonly maximumHeight = Number.POSITIVE_INFINITY;

	constructor(
		instantiationService: IInstantiationService,
		registry: CompositeRegistry<TestComposite>,
		storageService: IStorageService,
		themeService: IThemeService,
		layoutService: TestLayoutService,
	) {
		super(
			new TestNotificationService(),
			storageService,
			{} as IContextMenuService,
			layoutService,
			new MockKeybindingService(),
			NullHoverService,
			instantiationService,
			themeService,
			registry,
			'test.activeComposite',
			TestComposite.ID,
			'test',
			'test-composite',
			undefined,
			undefined,
			'testCompositePart',
			{ hasTitle: true },
		);
	}

	createTestComposite(): TestComposite {
		const composite = this.createComposite(TestComposite.ID);
		assert.ok(composite instanceof TestComposite);
		return composite;
	}

	showTestComposite(composite: TestComposite): void {
		this.showComposite(composite);
	}

	hideTestComposite(): void {
		this.hideActiveComposite();
	}

	removeTestComposite(): boolean {
		return this.removeComposite(TestComposite.ID);
	}

	hasCompositeOpenListeners(): boolean {
		return this.onDidCompositeOpen.hasListeners();
	}

	toJSON(): object {
		return {};
	}
}

suite('CompositePart', () => {

	const disposables = new DisposableStore();
	let fixture: HTMLElement;

	setup(() => {
		fixture = document.createElement('div');
		document.body.appendChild(fixture);
	});

	teardown(() => {
		fixture.remove();
		disposables.clear();
	});

	ensureNoDisposablesAreLeakedInTestSuite();

	function createPart(): TestCompositePart {
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		const registry = disposables.add(new TestCompositeRegistry());
		registry.register(new TestCompositeDescriptor());
		const part = disposables.add(new TestCompositePart(
			instantiationService,
			registry,
			instantiationService.get(IStorageService),
			instantiationService.get(IThemeService),
			new TestLayoutService(),
		));
		part.create(fixture);
		return part;
	}

	test('collects actions once after creation and refreshes them on subsequent title changes', () => {
		const part = createPart();
		const composite = part.createTestComposite();
		part.showTestComposite(composite);
		composite.rename('Renamed');
		assert.deepStrictEqual(composite.actionReads, ['Ready', 'Renamed']);
	});

	test('restores the title action context when reusing cached actions', () => {
		const part = createPart();
		const composite = part.createTestComposite();
		const resource = URI.file('/pinned.txt');
		const received: URI[] = [];
		composite.getActionsContext = () => resource;
		composite.actions.push(toAction({ id: 'test.action', label: 'Test', run: (uri: URI) => received.push(uri) }));

		part.showTestComposite(composite);
		fixture.querySelector<HTMLElement>('.title-actions .action-label')!.click();
		part.hideTestComposite();
		part.showTestComposite(composite);
		fixture.querySelector<HTMLElement>('.title-actions .action-label')!.click();

		assert.deepStrictEqual({ received, reads: composite.actionReads }, { received: [resource, resource], reads: ['Ready'] });
	});

	test('removing a composite disposes its progress scope listeners', () => {
		const part = createPart();
		part.createTestComposite();
		assert.strictEqual(part.hasCompositeOpenListeners(), true);

		assert.strictEqual(part.removeTestComposite(), true);
		assert.strictEqual(part.hasCompositeOpenListeners(), false);
	});
});
