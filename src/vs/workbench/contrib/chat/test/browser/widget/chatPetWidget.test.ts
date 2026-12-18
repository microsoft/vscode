/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import sinon from 'sinon';
import { IContextMenuDelegate } from '../../../../../../base/browser/contextmenu.js';
import { mainWindow } from '../../../../../../base/browser/window.js';
import { timeout } from '../../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { toDisposable } from '../../../../../../base/common/lifecycle.js';
import { FileAccess, Schemas } from '../../../../../../base/common/network.js';
import { deepClone } from '../../../../../../base/common/objects.js';
import { constObservable, observableValue } from '../../../../../../base/common/observable.js';
import { isMacintosh } from '../../../../../../base/common/platform.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IAccessibilityService } from '../../../../../../platform/accessibility/common/accessibility.js';
import { TestAccessibilityService } from '../../../../../../platform/accessibility/test/common/testAccessibilityService.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IContextMenuService } from '../../../../../../platform/contextview/browser/contextView.js';
import { NullLogService } from '../../../../../../platform/log/common/log.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../../platform/storage/common/storage.js';
import { TestTelemetryService } from '../../../../../../platform/telemetry/test/common/testTelemetryService.js';
import { TestStorageService } from '../../../../../test/common/workbenchTestServices.js';
import { workbenchInstantiationService } from '../../../../../test/browser/workbenchTestServices.js';
import { IWorkbenchEnvironmentService } from '../../../../../services/environment/common/environmentService.js';
import { IHostService } from '../../../../../services/host/browser/host.js';
import { ChatResponseModelChangeReason, IChatChangeEvent, IChatModel, IChatProgressResponseContent, IChatRequestModel, IChatResponseModel, IResponse } from '../../../common/model/chatModel.js';
import { ChatToolInvocation } from '../../../common/model/chatProgressTypes/chatToolInvocation.js';
import { ChatPetJumpGameModel, IChatPetJumpPlatform, IChatPetJumpWall } from '../../../common/chatPetJumpGame.js';
import { IChatToolInvocation, ToolConfirmKind } from '../../../common/chatService/chatService.js';
import { ToolDataSource, ToolInvocationPresentation } from '../../../common/tools/languageModelToolsService.js';
import { CHAT_PET_OPEN_ACHIEVEMENTS_COMMAND_ID, chatPetAchievements, ChatPetAccessoryIds, ChatPetAchievementIds, didExplicitlyEnableChatPetAutopilot, disabledChatPetAchievements, getChatPetAchievement, getChatPetAchievementForAccessory, getChatPetAchievementPresentation, isUserAuthoredChatPetCustomization, shouldUnlockChatPetIntegratedBrowserShare } from '../../../browser/chatPetAchievements.js';
import { ChatPetService, getChatPetVariant } from '../../../browser/chatPetService.js';
import { CHAT_PET_CHANGE_COLOR_COMMAND_ID, ChatPetColor, getChatPetColoredSprite } from '../../../browser/chatPetColors.js';
import '../../../browser/widget/media/chat.css';
import { drawChatPetComposite, drawChatPetPropeller, getChatPetAccessoryImageSource, getChatPetPropellerBounds, hasChatPetAccessoryImageDimensions, hasChatPetBodyImageDimensions, IChatPetFixedOrientationDecoration } from '../../../browser/widget/chatPetAccessoryRenderer.js';
import { getChatPetAccessoryRigFrame, getChatPetAccessoryRigPose, getChatPetAccessoryTrack, getChatPetAntennaeOcclusionBounds, getChatPetEyeAccessoryAnchor, getChatPetReducedMotionRigFrame } from '../../../browser/widget/chatPetAccessoryRig.js';
import { ChatPetJumpGameRetry } from '../../../browser/widget/chatPetJumpGame.js';
import { CHAT_PET_ACHIEVEMENT_UNLOCKED_DURATION, CHAT_PET_BOUNCE_RESULT_DURATION, CHAT_PET_CONFETTI_SCORE, CHAT_PET_CONFIRMATION_ATTENTION_DURATION, CHAT_PET_ICON_TRANSFORMATION_CHANCE, CHAT_PET_IDLE_SLEEP_DELAY, CHAT_PET_MOUSE_BOUNCE_RELEASE_GRACE_DURATION, CHAT_PET_OVERLAY_CLASS, CHAT_PET_WALL_IMPACT_DURATION, CHAT_PET_YAPPING_CHANCE, ChatPetBlinkController, ChatPetDirectionChangeController, ChatPetFacingController, ChatPetHopController, ChatPetWidget, IChatPetWidgetHost, advanceChatPetThrow, doesChatPetStateBlink, doesChatPetStateTrackCursor, drawChatPetAchievementStar, getChatPetAnchoredHorizontalPosition, getChatPetAnimationFrame, getChatPetBaseState, getChatPetBlinkDelay, getChatPetBuddyName, getChatPetClickInteraction, getChatPetDefaultHorizontalPosition, getChatPetDragPosition, getChatPetEyeAccessoryGazeOffset, getChatPetFallDuration, getChatPetFallTarget, getChatPetFrameDurations, getChatPetGazeDirection, getChatPetHorizontalAnchor, getChatPetHorizontalPlatformTop, getChatPetHorizontalPosition, getChatPetListPadding, getChatPetMouseBounceVelocity, getChatPetMouseCollisionTime, getChatPetPlatformTop, getChatPetRaisedPlatform, getChatPetStackPlatform, getChatPetStackPlatformTop, getChatPetRelativeHorizontalPosition, getChatPetRenderedState, getChatPetRespawnFrameDurations, getChatPetRestoredHorizontalPosition, getChatPetScale, getChatPetSpeechFrameDurations, getChatPetSpriteName, getChatPetSpriteSources, getChatPetThrowLanding, getChatPetThrowMaximumFallSpeed, getChatPetThrowRotation, getChatPetThrowVelocity, getChatPetVerticalOffset, getChatPetWallReboundVelocity, getChatPetWideSpriteHorizontalOffset, isChatPetImageSource, isChatPetKeyboardInteractionEnabled, isChatPetMouseBounceEligible, isChatPetMouseBounceGracePeriodElapsed, isChatPetMouseContact, isChatPetVisible, isChatPetWindowActive, setChatPetWideLayerOffset, shouldCelebrateChatPetBounceScore, shouldClaimChatPetWindowOnConstruction, shouldDismissChatPetBounceResult, shouldPlaceChatPetSpeechBubbleLeft, shouldSettleChatPetThrow } from '../../../browser/widget/chatPetWidget.js';

suite('ChatPetWidget', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const editorWindowEnvironment = new class extends mock<IWorkbenchEnvironmentService>() { override readonly isSessionsWindow = false; }();
	const agentsWindowEnvironment = new class extends mock<IWorkbenchEnvironmentService>() { override readonly isSessionsWindow = true; }();

	setup(() => {
		if (mainWindow.location.protocol === `${Schemas.file}:`) {
			sinon.stub(FileAccess, 'asBrowserUri').callsFake(resource => FileAccess.asFileUri(resource));
		}
	});
	teardown(() => sinon.restore());

	function createHopHarness(initialLeft = 48, minimumLeft = 0, maximumLeft = 96) {
		const events: string[] = [];
		let left = initialLeft;
		const controller = new ChatPetHopController({
			onDirectionChange: direction => events.push(`direction:${direction}`),
			onMove: delta => {
				left = getChatPetHorizontalPosition(left + delta, minimumLeft, maximumLeft);
				events.push(`move:${delta}:${left}`);
			},
			onStart: () => events.push('start'),
			onReducedMotionStart: () => events.push('reduced'),
			onRequest: () => events.push('request'),
		});
		return { controller, events, getLeft: () => left };
	}

	function createPetHost(parent: HTMLElement, dragBounds: HTMLElement, movementBounds: HTMLElement, hasInput = false): IChatPetWidgetHost {
		return {
			parent,
			dragBounds,
			movementBounds,
			model: constObservable(undefined),
			hasInput: constObservable(hasInput),
			inputChanged: Event.None,
			getPlatformTop: () => undefined,
			onDidChangePlatform: Event.None,
		};
	}

	class TestIntersectionObserver extends mock<IntersectionObserver>() {
		private readonly targets = new Set<Element>();

		constructor(private readonly callback: IntersectionObserverCallback) {
			super();
		}

		override observe(target: Element): void {
			this.targets.add(target);
		}

		override unobserve(target: Element): void {
			this.targets.delete(target);
		}

		override disconnect(): void {
			this.targets.clear();
		}

		setVisible(visible: boolean, element?: Element): void {
			if (this.targets.size === 0) {
				return;
			}
			this.callback([...this.targets].filter(target => !element || target === element).map(target => new class extends mock<IntersectionObserverEntry>() {
				override readonly target = target;
				override readonly isIntersecting = visible;
				override readonly boundingClientRect = target.getBoundingClientRect();
			}()), this);
		}
	}

	interface SubagentPetTestOptions {
		readonly initialModel?: IChatModel;
		readonly random?: () => number;
		readonly subagentPetArrivalDelay?: number;
	}

	function createHostTransitionHarness(motionReduced = false, initialTransition: IChatPetWidgetHost['transition'] = 'teleport', color?: ChatPetColor, intersectionObserverCtor?: typeof IntersectionObserver, setPlatformOccupation?: IChatPetWidgetHost['setPlatformOccupation'], supportsJumpGame = false, initializeService?: (service: ChatPetService) => void, options: SubagentPetTestOptions = {}) {
		const root = mainWindow.document.createElement('div');
		root.style.cssText = 'position:fixed;left:0;top:0;width:800px;height:640px';
		if (supportsJumpGame) {
			root.classList.add('monaco-workbench');
		}
		const firstParent = mainWindow.document.createElement('div');
		firstParent.style.cssText = 'position:absolute;left:180px;top:180px;width:400px;height:80px';
		const secondParent = mainWindow.document.createElement('div');
		secondParent.style.cssText = 'position:absolute;left:40px;top:480px;width:720px;height:80px';
		root.append(firstParent, secondParent);
		mainWindow.document.body.append(root);
		disposables.add(toDisposable(() => root.remove()));
		const platformChanged = disposables.add(new Emitter<void>());
		const inputChanged = disposables.add(new Emitter<void>());
		const additionalPlatforms: HTMLElement[] = [];
		const reducedMotionChanged = disposables.add(new Emitter<void>());
		let contextMenu: IContextMenuDelegate | undefined;
		const accessibilityService = new class extends TestAccessibilityService {
			override onDidChangeReducedMotion = reducedMotionChanged.event;
			override isMotionReduced(): boolean { return motionReduced; }
		}();
		let layout = () => { };
		class TestResizeObserver implements ResizeObserver {
			constructor(callback: ResizeObserverCallback) { layout = () => callback([], this); }
			observe(): void { }
			unobserve(): void { }
			disconnect(): void { }
		}
		const createHost = (parent: HTMLElement, transition: IChatPetWidgetHost['transition']): IChatPetWidgetHost => ({
			...createPetHost(parent, supportsJumpGame ? secondParent : parent, root),
			transition,
			inputChanged: inputChanged.event,
			getPlatformTop: () => parent.getBoundingClientRect().top,
			getPlatforms: supportsJumpGame ? () => [...new Set([parent, secondParent, ...additionalPlatforms])].map(element => {
				const bounds = element.getBoundingClientRect();
				return { left: bounds.left, right: bounds.right, top: bounds.top, element, isDefault: true, supportsJumpGame: element === parent };
			}) : undefined,
			onDidChangePlatform: platformChanged.event,
			setPlatformOccupation,
		});
		const firstHost = { ...createHost(firstParent, initialTransition), model: constObservable(options.initialModel) };
		const secondHost: IChatPetWidgetHost = {
			...createHost(secondParent, 'fall'),
			model: constObservable(new class extends mock<IChatModel>() {
				override readonly onDidChange = Event.None;
				override getRequests(): IChatRequestModel[] { return []; }
				override readonly hasActiveRequest = constObservable(true);
				override readonly lastRequestObs = constObservable(undefined);
			}()),
		};
		const storageService = disposables.add(new TestStorageService());
		const service = disposables.add(new ChatPetService(storageService, new TestTelemetryService(), new NullLogService(), editorWindowEnvironment));
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		instantiationService.stub(IStorageService, storageService);
		service.toggle();
		if (supportsJumpGame) {
			service.setHorizontalPosition(0.5);
		}
		if (color) {
			service.unlockAchievement(ChatPetAchievementIds.Blobby);
			service.setColor(color);
		}
		initializeService?.(service);
		const widget = disposables.add(new ChatPetWidget(
			firstHost, { resizeObserverCtor: TestResizeObserver, intersectionObserverCtor, random: options.random, subagentPetArrivalDelay: options.subagentPetArrivalDelay ?? 0 }, service, accessibilityService,
			new class extends mock<IContextMenuService>() {
				override showContextMenu(delegate: IContextMenuDelegate): void { contextMenu = delegate; }
			}(),
			new class extends mock<ICommandService>() { }(),
			new NullLogService(),
			new class extends mock<IHostService>() {
				override readonly hasFocus = true;
				override readonly onDidChangeFocus = Event.None;
				override readonly onDidChangeActiveWindow = Event.None;
			}(),
			instantiationService,
		));
		const button = firstParent.querySelector<HTMLElement>('.chat-pet-button')!;
		const overlay = firstParent.querySelector<HTMLElement>('.chat-pet-overlay')!;
		const effect = firstParent.querySelector<HTMLCanvasElement>('.chat-pet-respawn-effect')!;
		const effectImage = overlay.querySelector<HTMLImageElement>(':scope > img.chat-pet-spritesheet')!;
		button.classList.remove('entering');
		return {
			root, firstParent, secondParent, firstHost, secondHost, widget, service, storageService, button, overlay, effect, effectImage, platformChanged, inputChanged, additionalPlatforms,
			layout: () => layout(),
			getContextMenu: () => contextMenu,
			setReducedMotion: (value: boolean) => {
				motionReduced = value;
				reducedMotionChanged.fire();
			},
		};
	}

	function createSubagentPetTestHarness(options: SubagentPetTestOptions = {}, motionReduced = false) {
		return createHostTransitionHarness(motionReduced, undefined, undefined, undefined, undefined, false, undefined, options);
	}

	/**
	 * Resolves once `condition` holds. Pet transitions advance through sprite loads, CSS transitions,
	 * animation frames and timers, and every step that a test waits for changes the DOM, so the
	 * condition is checked after each DOM mutation. The whole document is observed because the
	 * overlay leaves its host while it relocates.
	 */
	function waitForPetAnimation(condition: () => boolean): Promise<void> {
		if (condition()) {
			return Promise.resolve();
		}
		return new Promise(resolve => {
			const observer = new mainWindow.MutationObserver(() => {
				if (condition()) {
					observer.disconnect();
					resolve();
				}
			});
			disposables.add(toDisposable(() => observer.disconnect()));
			observer.observe(mainWindow.document.body, { attributes: true, childList: true, subtree: true });
		});
	}

	/**
	 * Settles once the image's `load` event, which reveals a pending sprite, has been
	 * handled. `decode()` alone can resolve before it in WebKit. Call this right after
	 * the image's source changes, before yielding, since the event comes in a later task.
	 */
	function whenSpriteLoaded(image: HTMLImageElement): Promise<void> {
		return new Promise(resolve => image.addEventListener('load', () => resolve(), { once: true }));
	}

	function getPetFallKeyframes(button: HTMLElement) {
		return button.getAnimations().flatMap(animation => animation.effect instanceof mainWindow.KeyframeEffect
			? animation.effect.getKeyframes().filter(frame => frame.top !== undefined).map(frame => frame.top)
			: []);
	}

	function dispatchJumpGameKey(button: HTMLElement, keyCode: number, type = 'keydown'): KeyboardEvent {
		const event = new mainWindow.KeyboardEvent(type, { bubbles: true, cancelable: true });
		Object.defineProperty(event, 'keyCode', { value: keyCode });
		button.dispatchEvent(event);
		return event;
	}

	async function fallInJumpGame(button: HTMLElement, root: HTMLElement): Promise<HTMLElement> {
		for (let i = 0; i < 3; i++) {
			dispatchJumpGameKey(button, 39);
			await waitForPetAnimation(() => button.dataset.state === 'falling');
			await waitForPetAnimation(() => !root.querySelector('.chat-pet-jump-game') || button.dataset.state === 'idle');
		}
		await waitForPetAnimation(() => !!root.querySelector('.chat-pet-jump-retry'));
		return root.querySelector<HTMLElement>('.chat-pet-jump-retry .monaco-button')!;
	}

	test('jump game is opt-in for the welcome perch, not ordinary chat surfaces', async () => {
		const ordinary = createHostTransitionHarness(true);
		await waitForPetAnimation(() => ordinary.button.dataset.state === 'idle');
		ordinary.button.click();
		const welcome = createHostTransitionHarness(true, 'teleport', undefined, undefined, undefined, true);
		await waitForPetAnimation(() => welcome.button.dataset.state === 'idle');
		const label = welcome.button.getAttribute('aria-label');
		welcome.button.click();
		assert.deepStrictEqual({
			ordinary: ordinary.widget.jumpGame,
			welcome: !!welcome.widget.jumpGame,
			label,
			platforms: welcome.root.querySelectorAll('.chat-pet-jump-platform').length > 1,
		}, {
			ordinary: undefined,
			welcome: true,
			label: 'Play Blobby\'s Jump Game. Activate the pet on this perch to play, or drag it to move it.',
			platforms: true,
		});
	});

	for (const width of [320, 800]) {
		test(`renders inline jump game keybinding labels at ${width}px`, async () => {
			const { root, button, layout } = createHostTransitionHarness(true, 'teleport', undefined, undefined, undefined, true);
			await waitForPetAnimation(() => button.dataset.state === 'idle');
			button.click();
			root.style.width = `${width}px`;
			layout();
			const hint = root.querySelector<HTMLElement>('.chat-pet-jump-hint')!;
			const keybindings = [...hint.querySelectorAll<HTMLElement>('.monaco-keybinding')];
			const left = isMacintosh ? '\u2190' : 'LeftArrow';
			const right = isMacintosh ? '\u2192' : 'RightArrow';
			assert.deepStrictEqual({
				text: hint.textContent,
				keys: keybindings.map(label => label.querySelector('.monaco-keybinding-key')?.textContent),
				inline: keybindings.every(label => mainWindow.getComputedStyle(label).display === 'inline-flex'),
				fits: hint.scrollWidth <= hint.clientWidth,
				accessibleLabel: button.getAttribute('aria-label'),
			}, {
				text: `Hold Space to charge, release to jump. ${left} / ${right} to hop or aim. Escape to exit. After a fall: R to retry, Z to reset.`,
				keys: ['Space', left, right, 'Escape', 'R', 'Z'],
				inline: true,
				fits: true,
				accessibleLabel: 'Blobby\'s jump game. Hold Space to charge and release to jump. Use Left and Right Arrow to hop or aim. Press Escape to exit. After a fall, wait for Blobby to land. Retry or R returns to the last safe spot in the same game; Reset or Z starts a new game.',
			});
		});
	}

	for (const reducedMotion of [false, true]) {
		test(`starts the game from the normal input surface through the pet menu (reduced motion: ${reducedMotion})`, async () => {
			const { root, firstHost, firstParent, secondParent, widget, button, getContextMenu } = createHostTransitionHarness(reducedMotion, 'teleport', undefined, undefined, undefined, true);
			widget.setHost({
				...firstHost,
				getPlatforms: () => firstHost.getPlatforms!().map(platform => ({ ...platform, isDefault: platform.element === secondParent })),
			});
			await waitForPetAnimation(() => button.dataset.state === 'idle');
			const initialBottom = button.getBoundingClientRect().bottom;
			button.focus();
			const keyboardEvent = new mainWindow.KeyboardEvent('keydown', { key: 'F10', code: 'F10', shiftKey: true, bubbles: true, cancelable: true });
			Object.defineProperty(keyboardEvent, 'keyCode', { value: 121 });
			button.dispatchEvent(keyboardEvent);
			const menu = getContextMenu();
			const action = menu?.getActions().find(action => action.id === 'chat.pet.playJumpGame');
			assert.ok(action);
			const actionState = { label: action.label, enabled: action.enabled };
			menu!.onHide?.(false);
			await action.run();
			assert.deepStrictEqual({
				initialBottom,
				actionState,
				playing: !!widget.jumpGame,
				focused: mainWindow.document.activeElement === button,
				perchBottom: button.getBoundingClientRect().bottom,
				platforms: root.querySelectorAll('.chat-pet-jump-platform').length > 1,
				menuAnchoredToPet: menu!.getAnchor() === button,
				menuKeyboardSelected: menu!.autoSelectItem,
				keyHandled: keyboardEvent.defaultPrevented,
			}, {
				initialBottom: secondParent.getBoundingClientRect().top,
				actionState: { label: 'Play Jump Game', enabled: true },
				playing: true, focused: true, perchBottom: firstParent.getBoundingClientRect().top, platforms: true,
				menuAnchoredToPet: true, menuKeyboardSelected: true, keyHandled: true,
			});
		});
	}

	test('only offers the game menu action on hosts with a visible welcome perch and rechecks stale actions', async () => {
		const ordinary = createHostTransitionHarness(true);
		ordinary.button.dispatchEvent(new mainWindow.MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
		const ordinaryHasAction = ordinary.getContextMenu()?.getActions().some(action => action.id === 'chat.pet.playJumpGame');
		const { firstParent, widget, button, getContextMenu } = createHostTransitionHarness(true, 'teleport', undefined, undefined, undefined, true);
		button.dispatchEvent(new mainWindow.MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
		const menu = getContextMenu();
		const action = menu?.getActions().find(action => action.id === 'chat.pet.playJumpGame');
		assert.ok(action);
		menu!.onHide?.(false);
		firstParent.style.visibility = 'hidden';
		await action.run();
		button.dispatchEvent(new mainWindow.MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
		assert.deepStrictEqual({
			ordinaryHasAction,
			hiddenHasAction: getContextMenu()?.getActions().some(action => action.id === 'chat.pet.playJumpGame'),
			game: widget.jumpGame,
		}, { ordinaryHasAction: false, hiddenHasAction: false, game: undefined });
	});

	for (const scale of [1, 2]) {
		test(`keeps controls inside the minimum game height and cancels below it (scale: ${scale})`, async () => {
			const { root, firstParent, widget, service, button, layout } = createHostTransitionHarness(true, 'teleport', undefined, undefined, undefined, true);
			service.setScale(scale);
			await waitForPetAnimation(() => button.dataset.state === 'idle');
			button.click();
			const game = widget.jumpGame;
			assert.ok(game);
			dispatchJumpGameKey(button, 32);
			const minimumHeight = 48 * scale + 80;
			root.style.height = `${minimumHeight}px`;
			firstParent.style.top = `${48 * scale + 48}px`;
			layout();
			const gauge = root.querySelector<HTMLElement>('.chat-pet-jump-charge')!;
			const bounds = root.getBoundingClientRect();
			const atBoundary = {
				playing: widget.jumpGame === game,
				petInside: button.getBoundingClientRect().top >= bounds.top && button.getBoundingClientRect().bottom <= bounds.bottom,
				gaugeInside: gauge.getBoundingClientRect().top >= bounds.top && gauge.getBoundingClientRect().bottom <= bounds.bottom,
			};
			root.style.height = `${minimumHeight - 1}px`;
			layout();
			assert.deepStrictEqual({
				atBoundary,
				playingAfterShrink: !!widget.jumpGame,
				effectsAfterShrink: root.querySelectorAll('.chat-pet-jump-effects').length,
			}, {
				atBoundary: { playing: true, petInside: true, gaugeInside: true },
				playingAfterShrink: false, effectsAfterShrink: 0,
			});
		});
	}

	for (const height of [60, 80]) {
		test(`cancels the game after shrinking its playfield to ${height}px`, async () => {
			const { root, widget, button, layout } = createHostTransitionHarness(true, 'teleport', undefined, undefined, undefined, true);
			await waitForPetAnimation(() => button.dataset.state === 'idle');
			button.click();
			root.style.height = `${height}px`;
			layout();
			assert.deepStrictEqual({
				playing: !!widget.jumpGame, effects: root.querySelectorAll('.chat-pet-jump-effects').length,
			}, { playing: false, effects: 0 });
		});
	}

	test('shows the charge bar only while holding Space on a platform', async () => {
		const { root, widget, button } = createHostTransitionHarness(true, 'teleport', undefined, undefined, undefined, true);
		button.click();
		const game = widget.jumpGame!;
		const gauge = root.querySelector<HTMLElement>('.chat-pet-jump-charge')!;
		const initiallyVisible = gauge.checkVisibility();
		dispatchJumpGameKey(button, 32);
		const chargingVisible = gauge.checkVisibility();
		await waitForPetAnimation(() => !!root.querySelector('.chat-pet-jump-charge.full'));
		dispatchJumpGameKey(button, 32, 'keyup');
		const afterReleaseVisible = gauge.checkVisibility();
		dispatchJumpGameKey(button, 32);
		const airborneVisible = gauge.checkVisibility();
		game.pause();
		assert.deepStrictEqual({ initiallyVisible, chargingVisible, afterReleaseVisible, airborneVisible, pausedVisible: gauge.checkVisibility() }, {
			initiallyVisible: false, chargingVisible: true, afterReleaseVisible: false, airborneVisible: false, pausedVisible: false,
		});
	});

	test('shows hops above the device-local high score and retains only the high score between runs', async () => {
		let hops = 0;
		sinon.stub(ChatPetJumpGameModel.prototype, 'hops').get(() => hops);
		const { root, widget, button, storageService } = createHostTransitionHarness(true, 'teleport', undefined, undefined, undefined, true);
		await waitForPetAnimation(() => button.dataset.state === 'idle');
		const readScore = () => [...root.querySelectorAll('.chat-pet-jump-hops, .chat-pet-jump-high-score')].map(element => element.textContent);
		button.click();
		const initial = readScore();
		hops = 7;
		dispatchJumpGameKey(button, 13);
		const playing = readScore();
		const hopsBounds = root.querySelector('.chat-pet-jump-hops')!.getBoundingClientRect();
		const highScoreBounds = root.querySelector('.chat-pet-jump-high-score')!.getBoundingClientRect();
		const accessible = widget.jumpGame!.getAccessibleContent();
		dispatchJumpGameKey(button, 27);
		const hiddenAfterExit = root.querySelector('.chat-pet-jump-score') === null;
		hops = 0;
		button.click();
		assert.deepStrictEqual({
			initial, playing, restarted: readScore(), hiddenAfterExit,
			stacked: highScoreBounds.top >= hopsBounds.bottom,
			stored: storageService.getNumber('chat.vscodePet.jumpGame.highScore', StorageScope.APPLICATION),
			localOnly: storageService.keys(StorageScope.APPLICATION, StorageTarget.MACHINE).includes('chat.vscodePet.jumpGame.highScore'),
			accessible: accessible.includes('Hops: 7. High score: 7.'),
		}, {
			initial: ['Hops: 0', 'High score: 0'], playing: ['Hops: 7', 'High score: 7'], restarted: ['Hops: 0', 'High score: 7'],
			hiddenAfterExit: true, stacked: true, stored: 7, localOnly: true, accessible: true,
		});
	});

	test('updates an open score counter from storage without letting a lower score overwrite the best', async () => {
		const { root, button, storageService } = createHostTransitionHarness(true, 'teleport', undefined, undefined, undefined, true);
		storageService.store('chat.vscodePet.jumpGame.highScore', 12, StorageScope.APPLICATION, StorageTarget.MACHINE);
		await waitForPetAnimation(() => button.dataset.state === 'idle');
		button.click();
		const initial = root.querySelector('.chat-pet-jump-high-score')!.textContent;
		storageService.store('chat.vscodePet.jumpGame.highScore', 20, StorageScope.APPLICATION, StorageTarget.MACHINE);
		const updated = root.querySelector('.chat-pet-jump-high-score')!.textContent;
		storageService.store('chat.vscodePet.jumpGame.highScore', 3, StorageScope.APPLICATION, StorageTarget.MACHINE);
		assert.deepStrictEqual({
			initial, updated, final: root.querySelector('.chat-pet-jump-high-score')!.textContent,
			stored: storageService.getNumber('chat.vscodePet.jumpGame.highScore', StorageScope.APPLICATION),
		}, { initial: 'High score: 12', updated: 'High score: 20', final: 'High score: 20', stored: 20 });
	});

	test('recovers an invalid stored high score instead of rendering NaN', async () => {
		const { root, button, storageService } = createHostTransitionHarness(true, 'teleport', undefined, undefined, undefined, true);
		storageService.store('chat.vscodePet.jumpGame.highScore', 'invalid', StorageScope.APPLICATION, StorageTarget.MACHINE);
		await waitForPetAnimation(() => button.dataset.state === 'idle');
		button.click();
		assert.deepStrictEqual({
			label: root.querySelector('.chat-pet-jump-high-score')!.textContent,
			stored: storageService.getNumber('chat.vscodePet.jumpGame.highScore', StorageScope.APPLICATION),
		}, { label: 'High score: 0', stored: 0 });
	});

	test('renders distinct hazard markings and describes moving ledges, crumbling ledges, and walls accessibly', async () => {
		const platforms: IChatPetJumpPlatform[] = [
			{ id: 0, left: 320, width: 144, height: 0, kind: 'static', collapseProgress: 0, fallDistance: 0 },
			{ id: 5, left: 400, width: 80, height: 60, kind: 'moving', collapseProgress: 0, fallDistance: 0 },
			{ id: 9, left: 300, width: 70, height: 120, kind: 'crumbling', collapseProgress: 0.5, fallDistance: 0 },
		];
		const walls: IChatPetJumpWall[] = [{ id: 12, left: 500, width: 8, bottom: 60, top: 160 }];
		sinon.stub(ChatPetJumpGameModel.prototype, 'platforms').get(() => platforms);
		sinon.stub(ChatPetJumpGameModel.prototype, 'walls').get(() => walls);
		const advance = sinon.spy(ChatPetJumpGameModel.prototype, 'advance');
		const { root, widget, button } = createHostTransitionHarness(true, 'teleport', undefined, undefined, undefined, true);
		await waitForPetAnimation(() => button.dataset.state === 'idle');
		button.click();
		const game = widget.jumpGame!;
		game.pause();
		const callsBeforePause = advance.callCount;
		await new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => mainWindow.requestAnimationFrame(() => resolve())));
		const content = game.getAccessibleContent();
		const before = {
			moving: root.querySelectorAll('.chat-pet-jump-platform.moving').length,
			crumbling: root.querySelector<HTMLElement>('.chat-pet-jump-platform.crumbling-active .chat-pet-jump-platform-integrity')?.style.transform === 'scaleX(0.5)',
			walls: root.querySelectorAll('.chat-pet-jump-wall').length,
			paused: advance.callCount === callsBeforePause,
			accessible: content.includes('Moving horizontally.') && content.includes('Crumbles after landing.') && content.includes('Wall beside platform 12'),
			help: game.getHelp().includes('Only the high score is saved on this device'),
		};
		platforms[2] = { ...platforms[2], collapseProgress: 1, fallDistance: 250 };
		game.layout();
		const collapsed = {
			visible: root.querySelectorAll('.chat-pet-jump-platform.crumbling').length,
			describedAsLandable: game.getAccessibleContent().includes('Platform 9:'),
		};
		game.resume();
		dispatchJumpGameKey(button, 27);
		assert.deepStrictEqual({ before, collapsed, cleaned: root.querySelectorAll('.chat-pet-jump-effects, .chat-pet-jump-score, .chat-pet-jump-wall').length }, {
			before: { moving: 1, crumbling: true, walls: 1, paused: true, accessible: true, help: true },
			collapsed: { visible: 0, describedAsLandable: false }, cleaned: 0,
		});
	});

	test('charged game jumps scroll platforms, keep the pet in view, and leave the host and pet preferences untouched', async () => {
		const { widget, root, firstParent, button, overlay, service } = createHostTransitionHarness(true, 'teleport', undefined, undefined, undefined, true);
		const position = service.horizontalPosition.get();
		const initialPetBounds = button.getBoundingClientRect();
		const initialHostBounds = firstParent.getBoundingClientRect();
		const draft = mainWindow.document.createElement('textarea');
		draft.value = 'Keep this unsent draft';
		root.appendChild(draft);
		button.click();
		const effects = root.querySelector<HTMLElement>('.chat-pet-jump-effects')!;
		const platform = effects.querySelector<HTMLElement>('.chat-pet-jump-platform')!;
		const platformTop = platform.getBoundingClientRect().top;
		const chargeEvent = dispatchJumpGameKey(button, 32);
		await waitForPetAnimation(() => !!effects.querySelector('.chat-pet-jump-charge.full'));
		const filledCells = effects.querySelectorAll('.chat-pet-jump-charge-cell.filled').length;
		dispatchJumpGameKey(button, 39);
		const releaseEvent = dispatchJumpGameKey(button, 32, 'keyup');
		await waitForPetAnimation(() => platform.getBoundingClientRect().top > platformTop + 5);
		const inFlight = {
			petTop: button.getBoundingClientRect().top,
			platformScrolled: platform.getBoundingClientRect().top > platformTop,
			hostBounds: firstParent.getBoundingClientRect().toJSON(),
		};
		dispatchJumpGameKey(button, 27);
		assert.deepStrictEqual({
			inputConsumed: chargeEvent.defaultPrevented && releaseEvent.defaultPrevented,
			filledCells,
			inFlight,
			game: widget.jumpGame,
			restoredParent: overlay.parentElement === firstParent,
			restoredPetTop: button.getBoundingClientRect().top,
			effectsRemaining: effects.isConnected,
			focusRestored: mainWindow.document.activeElement === button,
			position: service.horizontalPosition.get(),
			draft: draft.value,
		}, {
			inputConsumed: true,
			filledCells: 8,
			inFlight: { petTop: initialPetBounds.top, platformScrolled: true, hostBounds: initialHostBounds.toJSON() },
			game: undefined,
			restoredParent: true,
			restoredPetTop: initialPetBounds.top,
			effectsRemaining: false,
			focusRestored: true,
			position,
			draft: 'Keep this unsent draft',
		});
	});

	for (const variant of ['stable', 'insiders'] as const) {
		test(`jump charge holds progressively crouched ${variant} sprites without changing the body footprint`, async () => {
			let charge = 0;
			sinon.stub(ChatPetJumpGameModel.prototype, 'charge').get(() => charge);
			const { root, widget, button, setReducedMotion } = createHostTransitionHarness(false, 'teleport', variant, undefined, undefined, true);
			await waitForPetAnimation(() => button.dataset.state === 'idle');
			button.click();
			const game = widget.jumpGame!;
			const footprint = button.getBoundingClientRect().toJSON();
			charge = 0.25;
			dispatchJumpGameKey(button, 32);
			await waitForPetAnimation(() => button.dataset.state === 'jump');
			const image = button.querySelector<HTMLImageElement>('.chat-pet-sprite:not(.hidden) img')!;
			const canvas = button.querySelector<HTMLCanvasElement>('.chat-pet-sprite:not(.hidden) canvas')!;
			const expected = mainWindow.document.createElement('canvas');
			expected.width = expected.height = 96;
			const context = expected.getContext('2d')!;
			const matchesFrame = (frame: number, direction: 'left' | 'right' = 'right') => {
				drawChatPetComposite(context, image, undefined, frame, frame, 96, 96, direction, 'jump');
				return canvas.toDataURL() === expected.toDataURL();
			};
			const partial = matchesFrame(1);
			charge = 0.75;
			dispatchJumpGameKey(button, 32);
			const full = matchesFrame(4);
			await timeout(650);
			const held = matchesFrame(4);
			dispatchJumpGameKey(button, 37);
			const aimed = matchesFrame(4, 'left');
			setReducedMotion(true);
			dispatchJumpGameKey(button, 32);
			const reduced = matchesFrame(1, 'left');
			setReducedMotion(false);
			dispatchJumpGameKey(button, 32);
			const restored = matchesFrame(4, 'left');
			const unchangedFootprint = button.getBoundingClientRect().toJSON();
			charge = 0;
			game.pause();
			await waitForPetAnimation(() => button.dataset.state === 'idle');
			const cancelled = root.querySelectorAll('.chat-pet-jump-charge-cell.filled').length === 0;
			game.resume();
			charge = 0.75;
			dispatchJumpGameKey(button, 32);
			await waitForPetAnimation(() => button.dataset.state === 'jump');
			dispatchJumpGameKey(button, 32, 'keyup');
			charge = 0;
			await waitForPetAnimation(() => button.dataset.state === 'falling');
			assert.deepStrictEqual({
				partial, full, held, aimed, reduced, restored, cancelled,
				footprint: unchangedFootprint,
				airborne: game.getAccessibleContent().includes('Rising.'),
			}, { partial: true, full: true, held: true, aimed: true, reduced: true, restored: true, cancelled: true, footprint, airborne: true });
		});
	}

	for (const { previousDirection, reducedMotion } of [{ previousDirection: -1, reducedMotion: false }, { previousDirection: 1, reducedMotion: true }]) {
		test(`charged crouch follows left and right aiming after a normal hop (reduced motion: ${reducedMotion})`, async () => {
			const { root, widget, button } = createHostTransitionHarness(reducedMotion, 'teleport', undefined, undefined, undefined, true);
			await waitForPetAnimation(() => button.dataset.state === 'idle');
			dispatchJumpGameKey(button, previousDirection < 0 ? 37 : 39);
			await waitForPetAnimation(() => button.dataset.state === 'jump');
			await waitForPetAnimation(() => button.dataset.state === 'idle');
			button.click();
			const game = widget.jumpGame!;
			dispatchJumpGameKey(button, 32);
			await waitForPetAnimation(() => !!root.querySelector('.chat-pet-jump-charge.full'));
			const canvas = button.querySelector<HTMLCanvasElement>('.chat-pet-sprite:not(.hidden) canvas')!;
			const player = { ...game.model.player };
			const aiming = [-1, 1, -1, 1].map(direction => {
				dispatchJumpGameKey(button, direction < 0 ? 37 : 39);
				const transform = new mainWindow.DOMMatrix(mainWindow.getComputedStyle(canvas).transform);
				return {
					facing: transform.a,
					direction: game.model.direction,
					charge: game.model.charge,
					charging: game.model.charging,
					player: { ...game.model.player },
					pose: button.dataset.state,
				};
			});
			dispatchJumpGameKey(button, 32, 'keyup');
			assert.deepStrictEqual({ aiming, launchVelocityX: game.model.player.velocityX }, {
				aiming: [-1, 1, -1, 1].map(direction => ({
					facing: direction, direction, charge: 1, charging: true, player: { ...player }, pose: 'jump',
				})),
				launchVelocityX: 280,
			});
		});
	}

	for (const interaction of ['focus', 'tab']) {
		test(`${interaction} away offers recovery after landing without stealing input focus`, async () => {
			const { widget, root, button, overlay } = createHostTransitionHarness(true, 'teleport', undefined, undefined, undefined, true);
			const input = mainWindow.document.createElement('textarea');
			root.appendChild(input);
			button.click();
			const initialPlatforms = deepClone(widget.jumpGame!.model.platforms);
			dispatchJumpGameKey(button, 32);
			const focusedBefore = mainWindow.document.activeElement === button;
			if (interaction === 'tab') {
				dispatchJumpGameKey(button, 9);
			}
			input.focus();
			const space = dispatchJumpGameKey(input, 32);
			await waitForPetAnimation(() => button.dataset.state === 'splat');
			const recoveryDuringLanding = !!root.querySelector('.chat-pet-jump-retry');
			await waitForPetAnimation(() => button.dataset.state === 'idle');
			assert.deepStrictEqual({
				gameActive: !!widget.jumpGame,
				focusedBefore,
				captured: space.defaultPrevented,
				focus: mainWindow.document.activeElement === input,
				overlay: overlay.classList.contains('chat-pet-jump-game'),
				recoveryDuringLanding,
				buttons: [...root.querySelectorAll('.chat-pet-jump-retry .monaco-button')].map(button => button.getAttribute('aria-label')),
			}, {
				gameActive: false, focusedBefore: true, captured: false, focus: true, overlay: false,
				recoveryDuringLanding: false,
				buttons: ['Retry Blobby\'s Jump from Before the Fall (R)', 'Reset Blobby\'s Jump Game to the Start (Z)'],
			});
			root.querySelector<HTMLElement>('.chat-pet-jump-retry .monaco-button')!.click();
			assert.deepStrictEqual(widget.jumpGame?.model.platforms, initialPlatforms);
		});
	}

	test('accessibility help pauses the game and resumes without a stuck charge', () => {
		const { widget, root, button } = createHostTransitionHarness(true, 'teleport', undefined, undefined, undefined, true);
		const help = mainWindow.document.createElement('textarea');
		root.appendChild(help);
		button.click();
		const game = widget.jumpGame!;
		dispatchJumpGameKey(button, 32);
		game.pause();
		help.focus();
		const stillPlaying = widget.jumpGame === game;
		const content = game.getAccessibleContent();
		game.resume();
		const restored = mainWindow.document.activeElement === button;
		dispatchJumpGameKey(button, 32, 'keyup');
		assert.deepStrictEqual({
			stillPlaying,
			restored,
			grounded: game.getAccessibleContent().includes('On platform 0.'),
			contentHasPlatforms: content.includes('Platform 1:'),
			hasHelp: game.getHelp().includes('<keybinding:editor.action.accessibleView>'),
			charge: root.querySelectorAll('.chat-pet-jump-charge-cell.filled').length,
		}, { stillPlaying: true, restored: true, grounded: true, contentHasPlatforms: true, hasHelp: true, charge: 0 });
	});

	test('host changes, disabling the pet, and disposal remove the entire game layer', () => {
		const results = [];
		for (const action of ['host', 'disable', 'dispose']) {
			const { widget, root, button, overlay, service, secondHost } = createHostTransitionHarness(true, 'teleport', undefined, undefined, undefined, true);
			button.click();
			if (action === 'host') {
				widget.setHost(secondHost);
			} else if (action === 'disable') {
				service.toggle();
			} else {
				widget.dispose();
			}
			results.push({
				game: widget.jumpGame,
				layer: overlay.classList.contains('chat-pet-jump-game'),
				platforms: root.querySelectorAll('.chat-pet-jump-platform').length,
			});
		}
		assert.deepStrictEqual(results, Array.from({ length: 3 }, () => ({ game: undefined, layer: false, platforms: 0 })));
	});

	for (const surface of ['input', 'raised']) {
		test(`typing ends the game with a straight fall onto the ${surface} surface`, async () => {
			const { root, widget, button, overlay, firstParent, secondParent, inputChanged, additionalPlatforms } = createHostTransitionHarness(false, 'teleport', undefined, undefined, undefined, true);
			const shelf = mainWindow.document.createElement('div');
			shelf.style.cssText = 'position:absolute;left:40px;top:340px;width:720px;height:20px';
			if (surface === 'raised') {
				root.appendChild(shelf);
				additionalPlatforms.push(shelf);
			}
			const input = mainWindow.document.createElement('textarea');
			secondParent.appendChild(input);
			button.click();
			dispatchJumpGameKey(button, 39);
			const effects = root.querySelector<HTMLElement>('.chat-pet-jump-effects')!;
			await waitForPetAnimation(() => button.getBoundingClientRect().left > 380);
			const departure = button.getBoundingClientRect();
			input.value = 'Keep typing here';
			inputChanged.fire();
			input.focus();
			const handoff = {
				gameActive: !!widget.jumpGame,
				falling: button.classList.contains('throwing'),
				left: button.getBoundingClientRect().left,
				top: button.getBoundingClientRect().top,
				fading: effects.classList.contains('exiting'),
				foregroundLayer: overlay.classList.contains('relocating'),
			};
			const target = surface === 'raised' ? shelf : secondParent;
			await waitForPetAnimation(() => !button.classList.contains('throwing') && Math.abs(button.getBoundingClientRect().bottom - target.getBoundingClientRect().top) < 1);
			await waitForPetAnimation(() => !effects.isConnected);
			assert.deepStrictEqual({
				handoff,
				landingLeft: button.getBoundingClientRect().left,
				focusKept: mainWindow.document.activeElement === input,
				draft: input.value,
				dead: button.classList.contains('hidden'),
				effectsRemaining: root.querySelectorAll('.chat-pet-jump-effects').length,
				hostRestored: overlay.parentElement === firstParent && !overlay.classList.contains('relocating'),
			}, {
				handoff: { gameActive: false, falling: true, left: departure.left, top: departure.top, fading: true, foregroundLayer: true },
				landingLeft: departure.left,
				focusKept: true,
				draft: 'Keep typing here',
				dead: false,
				effectsRemaining: 0,
				hostRestored: true,
			});
		});
	}

	for (const activation of ['click', 'Z', 'Enter', 'Space'] as const) {
		test(`resets a fallen jump game using ${activation} and keeps the high score`, async () => {
			const { root, widget, button, storageService, firstParent } = createHostTransitionHarness(true, 'teleport', undefined, undefined, undefined, true);
			storageService.store('chat.vscodePet.jumpGame.highScore', 7, StorageScope.APPLICATION, StorageTarget.MACHINE);
			button.click();
			const game = widget.jumpGame!;
			const startPlatform = firstParent.getBoundingClientRect();
			const petSize = button.getBoundingClientRect().width;
			const initiallyHidden = !root.querySelector('.chat-pet-jump-retry');
			const previousPlatforms = [...root.querySelectorAll('.chat-pet-jump-platform')];
			await fallInJumpGame(button, root);
			const reset = root.querySelector<HTMLElement>('.chat-pet-jump-retry .monaco-button:nth-child(2)')!;
			const fallen = {
				playing: !!widget.jumpGame,
				focused: mainWindow.document.activeElement === button,
				outlines: [...root.querySelectorAll<HTMLElement>('.chat-pet-jump-retry .monaco-button')].map(element => mainWindow.getComputedStyle(element).outlineStyle),
				accessible: reset.closest('[aria-hidden="true"]') === null && reset.getAttribute('aria-label') === 'Reset Blobby\'s Jump Game to the Start (Z)',
				keycap: reset.querySelector('.monaco-keybinding-key')?.textContent,
				abovePet: reset.getBoundingClientRect().bottom < button.getBoundingClientRect().top,
			};
			if (activation === 'click') {
				reset.dispatchEvent(new mainWindow.PointerEvent('pointerdown', { bubbles: true }));
				reset.click();
			} else if (activation === 'Z') {
				dispatchJumpGameKey(button, 90);
			} else {
				reset.focus();
				dispatchJumpGameKey(reset, activation === 'Enter' ? 13 : 32);
				if (activation === 'Space') {
					dispatchJumpGameKey(button, 32, 'keyup');
				}
			}
			const restarted = {
				playing: !!widget.jumpGame && widget.jumpGame !== game,
				focused: mainWindow.document.activeElement === button,
				recoveryHidden: !reset.checkVisibility(),
				grounded: widget.jumpGame?.getAccessibleContent().includes('On platform 0.'),
				score: [...root.querySelectorAll('.chat-pet-jump-hops, .chat-pet-jump-high-score')].map(element => element.textContent),
				oldPlatformsRemoved: previousPlatforms.every(platform => !platform.isConnected),
				charge: root.querySelectorAll('.chat-pet-jump-charge-cell.filled').length,
				teleported: { left: button.getBoundingClientRect().left, top: button.getBoundingClientRect().top },
				falling: button.classList.contains('throwing'),
			};
			dispatchJumpGameKey(button, 32);
			await waitForPetAnimation(() => !!root.querySelector('.chat-pet-jump-charge-cell.filled'));
			assert.deepStrictEqual({ initiallyHidden, fallen, restarted }, {
				initiallyHidden: true,
				fallen: { playing: false, focused: true, outlines: ['none', 'none'], accessible: true, keycap: 'Z', abovePet: true },
				restarted: {
					playing: true, focused: true, recoveryHidden: true, grounded: true,
					score: ['Hops: 0', 'High score: 7'], oldPlatformsRemoved: true, charge: 0,
					teleported: { left: (startPlatform.left + startPlatform.right - petSize) / 2, top: startPlatform.top - petSize }, falling: false,
				},
			});
		});
	}

	for (const reducedMotion of [false, true]) {
		test(`retry teleports to the last takeoff position in the same game (reduced motion: ${reducedMotion})`, async () => {
			const { root, widget, button } = createHostTransitionHarness(reducedMotion, 'teleport', undefined, undefined, undefined, true);
			button.click();
			const game = widget.jumpGame!;
			for (let hop = 0; hop < 2; hop++) {
				dispatchJumpGameKey(button, 39);
				await waitForPetAnimation(() => button.dataset.state === 'falling');
				await waitForPetAnimation(() => button.dataset.state === 'idle');
			}
			const before = { ...game.model.player };
			const position = button.getBoundingClientRect().toJSON();
			const platforms = game.model.platforms.map(platform => ({ left: platform.left, height: platform.height, kind: platform.kind }));
			dispatchJumpGameKey(button, 39);
			await waitForPetAnimation(() => !!root.querySelector('.chat-pet-jump-retry'));
			const buttons = [...root.querySelectorAll<HTMLElement>('.chat-pet-jump-retry .monaco-button')];
			const labels = buttons.map(button => button.getAttribute('aria-label'));
			const keys = [...root.querySelectorAll('.chat-pet-jump-retry .monaco-keybinding-key')].map(element => element.textContent);
			buttons[1].focus();
			dispatchJumpGameKey(buttons[1], 37);
			const retryFocused = mainWindow.document.activeElement === buttons[0];
			if (reducedMotion) {
				dispatchJumpGameKey(buttons[0], 82);
			} else {
				buttons[0].click();
			}
			assert.deepStrictEqual({
				labels, keys, retryFocused,
				sameModel: widget.jumpGame?.model === game.model,
				player: widget.jumpGame?.model.player,
				position: button.getBoundingClientRect().toJSON(),
				platforms: widget.jumpGame?.model.platforms.map(platform => ({ left: platform.left, height: platform.height, kind: platform.kind })),
				falling: button.classList.contains('throwing'),
				recoveryRemoved: !root.querySelector('.chat-pet-jump-retry'),
				focused: mainWindow.document.activeElement === button,
				charge: widget.jumpGame?.model.charge,
			}, {
				labels: ['Retry Blobby\'s Jump from Before the Fall (R)', 'Reset Blobby\'s Jump Game to the Start (Z)'],
				keys: ['R', 'Z'], retryFocused: true,
				sameModel: true, player: before, position, platforms,
				falling: false, recoveryRemoved: true, focused: true, charge: 0,
			});
			dispatchJumpGameKey(button, 32);
			await waitForPetAnimation(() => !!root.querySelector('.chat-pet-jump-charge-cell.filled'));
		});
	}

	test('Escape dismisses the landed recovery prompt and releases both shortcuts', async () => {
		const { root, widget, button } = createHostTransitionHarness(true, 'teleport', undefined, undefined, undefined, true);
		button.click();
		const game = widget.jumpGame!;
		const retry = await fallInJumpGame(button, root);
		dispatchJumpGameKey(button, 27);
		const keys = [82, 90].map(key => dispatchJumpGameKey(button, key).defaultPrevented);
		assert.deepStrictEqual({
			describesRetry: game.getHelp().includes('Once Blobby has landed and recovered, Retry and Reset appear above the pet.'),
			game: widget.jumpGame,
			retryRemoved: !retry.isConnected,
			focused: mainWindow.document.activeElement === button,
			keysConsumed: keys,
		}, { describesRetry: true, game: undefined, retryRemoved: true, focused: true, keysConsumed: [false, false] });
	});

	suite('jump game recovery controls', () => {
		function createRecoveryHarness(screenReaderOptimized = false) {
			const root = mainWindow.document.createElement('div');
			root.className = 'monaco-workbench';
			root.style.cssText = 'position:fixed;left:0;top:0;width:800px;height:640px';
			mainWindow.document.body.appendChild(root);
			disposables.add(toDisposable(() => root.remove()));
			const overlay = root.appendChild(mainWindow.document.createElement('div'));
			overlay.className = 'chat-pet-overlay';
			const pet = overlay.appendChild(mainWindow.document.createElement('button'));
			pet.className = 'chat-pet-button';
			pet.style.cssText = 'left:376px;top:400px';
			const input = root.appendChild(mainWindow.document.createElement('input'));
			const actions: string[] = [];
			const instantiationService = workbenchInstantiationService(undefined, disposables);
			const screenReaderChanged = disposables.add(new Emitter<void>());
			instantiationService.stub(IAccessibilityService, new class extends TestAccessibilityService {
				override readonly onDidChangeScreenReaderOptimized = screenReaderChanged.event;
				override isScreenReaderOptimized(): boolean { return screenReaderOptimized; }
			}());
			const recovery = disposables.add(instantiationService.createInstance(ChatPetJumpGameRetry, overlay, pet, root,
				() => actions.push('retry'),
				() => actions.push('reset'),
				() => {
					actions.push('dismiss');
					recovery.dispose();
				},
			));
			const retry = overlay.querySelector<HTMLElement>('.chat-pet-jump-retry .monaco-button')!;
			return {
				root, recovery, pet, input, retry, actions,
				setScreenReaderOptimized: (value: boolean) => {
					screenReaderOptimized = value;
					screenReaderChanged.fire();
				},
			};
		}

		for (const theme of ['vs', 'vs-dark', 'hc-black', 'hc-light']) {
			test(`opaque buttons cover overlapping text when secondary colors are translucent (${theme})`, () => {
				const { root, retry } = createRecoveryHarness();
				root.classList.add(theme);
				root.style.setProperty('--vscode-editor-background', '#202020');
				root.style.setProperty('--vscode-button-secondaryBackground', 'rgba(255, 255, 255, 0.06)');
				root.style.setProperty('--vscode-button-secondaryHoverBackground', 'rgba(255, 255, 255, 0.12)');
				const bounds = retry.getBoundingClientRect();
				const title = root.appendChild(mainWindow.document.createElement('h2'));
				title.textContent = 'Welcome text behind the recovery buttons';
				title.style.cssText = `position:fixed;left:${bounds.left}px;top:${bounds.top}px;width:${bounds.width}px;height:${bounds.height}px;margin:0`;
				const appearance = () => {
					const style = mainWindow.getComputedStyle(retry);
					return { background: style.backgroundColor, tint: style.backgroundImage };
				};
				const normal = appearance();
				const frontmost = retry.contains(mainWindow.document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2));
				retry.focus();
				retry.dispatchEvent(new mainWindow.MouseEvent('mouseover', { bubbles: true }));
				const interactiveBackground = appearance().background;
				assert.deepStrictEqual({ normal, interactiveBackground, frontmost }, {
					normal: { background: 'rgb(32, 32, 32)', tint: 'linear-gradient(rgba(255, 255, 255, 0.06), rgba(255, 255, 255, 0.06))' },
					interactiveBackground: 'rgb(32, 32, 32)',
					frontmost: true,
				});
			});
		}

		for (const focus of ['pet', 'input']) {
			test(`dismisses after five idle seconds without moving ${focus} focus`, () => {
				const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
				disposables.add(toDisposable(() => clock.restore()));
				const { pet, input, retry, actions } = createRecoveryHarness();
				(focus === 'pet' ? pet : input).focus();
				clock.tick(4_999);
				const before = { visible: retry.checkVisibility(), actions: [...actions] };
				clock.tick(1);
				assert.deepStrictEqual({
					before,
					removed: !retry.isConnected,
					actions,
					focused: mainWindow.document.activeElement === (focus === 'pet' ? pet : input),
					keysConsumed: [82, 90].map(key => dispatchJumpGameKey(pet, key).defaultPrevented),
				}, {
					before: { visible: true, actions: [] },
					removed: true, actions: ['dismiss'], focused: true, keysConsumed: [false, false],
				});
			});
		}

		for (const interaction of ['focus', 'hover']) {
			test(`keeps recovery available during ${interaction} and gives five more seconds afterward`, () => {
				const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
				disposables.add(toDisposable(() => clock.restore()));
				const { input, retry, actions } = createRecoveryHarness();
				const container = retry.parentElement!;
				clock.tick(4_000);
				if (interaction === 'focus') {
					retry.focus();
					retry.dispatchEvent(new mainWindow.FocusEvent('focusin', { bubbles: true }));
				} else {
					container.dispatchEvent(new mainWindow.MouseEvent('mouseenter'));
				}
				clock.tick(20_000);
				const whileInteracting = { visible: retry.checkVisibility(), actions: [...actions] };
				if (interaction === 'focus') {
					input.focus();
					retry.dispatchEvent(new mainWindow.FocusEvent('focusout', { bubbles: true, relatedTarget: input }));
					clock.tick(0);
				} else {
					container.dispatchEvent(new mainWindow.MouseEvent('mouseleave'));
				}
				clock.tick(4_999);
				const beforeExpiry = retry.checkVisibility();
				clock.tick(1);
				assert.deepStrictEqual({ whileInteracting, beforeExpiry, actions, removed: !retry.isConnected }, {
					whileInteracting: { visible: true, actions: [] }, beforeExpiry: true, actions: ['dismiss'], removed: true,
				});
			});
		}

		for (const initiallyOptimized of [false, true]) {
			test(`screen-reader recovery remains available until an action or explicit dismissal (initially optimized: ${initiallyOptimized})`, () => {
				const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
				disposables.add(toDisposable(() => clock.restore()));
				const { pet, retry, actions, setScreenReaderOptimized } = createRecoveryHarness(initiallyOptimized);
				clock.tick(4_999);
				setScreenReaderOptimized(true);
				clock.tick(60_000);
				const available = { visible: retry.checkVisibility(), actions: [...actions] };
				const activated = dispatchJumpGameKey(pet, 82).defaultPrevented;
				dispatchJumpGameKey(pet, 27);
				assert.deepStrictEqual({ available, activated, actions, removed: !retry.isConnected }, {
					available: { visible: true, actions: [] }, activated: true, actions: ['retry', 'dismiss'], removed: true,
				});
			});
		}

		test('disposal cancels the old timeout and a later prompt gets its own five seconds', () => {
			const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
			disposables.add(toDisposable(() => clock.restore()));
			const first = createRecoveryHarness();
			clock.tick(2_000);
			first.recovery.dispose();
			const second = createRecoveryHarness();
			clock.tick(3_000);
			const atOldDeadline = { first: [...first.actions], second: [...second.actions], visible: second.retry.checkVisibility() };
			clock.tick(1_999);
			const beforeNewDeadline = second.retry.checkVisibility();
			clock.tick(1);
			assert.deepStrictEqual({
				atOldDeadline, beforeNewDeadline,
				first: first.actions, second: second.actions, removed: !second.retry.isConnected,
			}, {
				atOldDeadline: { first: [], second: [], visible: true }, beforeNewDeadline: true,
				first: [], second: ['dismiss'], removed: true,
			});
		});
	});

	test('finishes falling and landing before offering retry without stealing input focus', async () => {
		const { root, widget, button, secondParent, inputChanged } = createHostTransitionHarness(false, 'teleport', undefined, undefined, undefined, true);
		button.click();
		const retryReady = fallInJumpGame(button, root);
		await waitForPetAnimation(() => !widget.jumpGame);
		const handoff = {
			playing: !!widget.jumpGame,
			falling: button.classList.contains('throwing'),
			retry: !!root.querySelector('.chat-pet-jump-retry'),
		};
		const input = mainWindow.document.createElement('textarea');
		secondParent.appendChild(input);
		input.focus();
		const retry = await retryReady;
		const landed = {
			onInput: Math.abs(button.getBoundingClientRect().bottom - secondParent.getBoundingClientRect().top) < 1,
			recovered: button.dataset.state === 'idle' && !button.classList.contains('throwing'),
			abovePet: retry.getBoundingClientRect().bottom < button.getBoundingClientRect().top,
			focusKept: mainWindow.document.activeElement === input,
		};
		const key = dispatchJumpGameKey(input, 82);
		inputChanged.fire();
		assert.deepStrictEqual({
			handoff, landed,
			keyConsumed: key.defaultPrevented,
			retryRemoved: !retry.isConnected,
			gameEffects: root.querySelectorAll('.chat-pet-jump-effects').length,
		}, {
			handoff: { playing: false, falling: true, retry: false },
			landed: { onInput: true, recovered: true, abovePet: true, focusKept: true },
			keyConsumed: false, retryRemoved: true, gameEffects: 0,
		});
	});

	test('waits for respawn and landing before offering retry when no surface catches the fall', async () => {
		const { root, widget, button, secondParent, effect } = createHostTransitionHarness(false, 'teleport', undefined, undefined, undefined, true);
		secondParent.style.width = '100px';
		button.click();
		const retryReady = fallInJumpGame(button, root);
		await waitForPetAnimation(() => button.classList.contains('hidden') && !effect.classList.contains('hidden'));
		const despawning = { game: !!widget.jumpGame, retry: !!root.querySelector('.chat-pet-jump-retry') };
		secondParent.style.width = '720px';
		const retry = await retryReady;
		assert.deepStrictEqual({
			despawning,
			landed: !button.classList.contains('hidden') && Math.abs(button.getBoundingClientRect().bottom - secondParent.getBoundingClientRect().top) < 1,
			abovePet: retry.getBoundingClientRect().bottom < button.getBoundingClientRect().top,
		}, { despawning: { game: false, retry: false }, landed: true, abovePet: true });
	});

	test('host changes and disabling the pet remove the landed retry prompt', async () => {
		const results = [];
		for (const action of ['host', 'disable']) {
			const { root, widget, button, service, secondHost } = createHostTransitionHarness(true, 'teleport', undefined, undefined, undefined, true);
			button.click();
			const retry = await fallInJumpGame(button, root);
			if (action === 'host') {
				widget.setHost(secondHost);
			} else {
				service.toggle();
			}
			results.push(!retry.isConnected);
		}
		assert.deepStrictEqual(results, [true, true]);
	});

	test('missing all normal surfaces uses the existing despawn and respawn sequence', async () => {
		const { root, widget, button, firstParent, secondParent, effect } = createHostTransitionHarness(false, 'teleport', undefined, undefined, undefined, true);
		button.click();
		const departure = button.getBoundingClientRect();
		secondParent.style.width = '100px';
		const recovery = fallInJumpGame(button, root);
		await waitForPetAnimation(() => !widget.jumpGame);
		const handoffLeft = button.getBoundingClientRect().left;
		await waitForPetAnimation(() => button.classList.contains('hidden') && !effect.classList.contains('hidden'));
		const despawning = { game: !!widget.jumpGame, effects: root.querySelectorAll('.chat-pet-jump-effects').length };
		secondParent.style.width = '720px';
		await waitForPetAnimation(() => !button.classList.contains('hidden') && !button.classList.contains('throwing')
			&& Math.abs(button.getBoundingClientRect().bottom - secondParent.getBoundingClientRect().top) < 1);
		await recovery;
		assert.deepStrictEqual({
			leftStartingPlatform: handoffLeft > departure.left,
			despawning,
			respawnEffectHidden: effect.classList.contains('hidden'),
			landedBelowWelcome: button.getBoundingClientRect().bottom > firstParent.getBoundingClientRect().top,
		}, { leftStartingPlatform: true, despawning: { game: false, effects: 0 }, respawnEffectHidden: true, landedBelowWelcome: true });
	});

	test('game and backdrop fade together without outlining the pet or intercepting the input', async () => {
		const { root, button } = createHostTransitionHarness(false, 'teleport', undefined, undefined, undefined, true);
		button.click();
		const effects = root.querySelector<HTMLElement>('.chat-pet-jump-effects')!;
		const backdrop = effects.querySelector<HTMLElement>('.chat-pet-jump-backdrop')!;
		const fadeIn = effects.getAnimations()[0];
		assert.ok(fadeIn.effect instanceof mainWindow.KeyframeEffect);
		const entering = fadeIn.effect.getKeyframes().map(frame => Number(frame.opacity));
		fadeIn.finish();
		await fadeIn.finished;
		const buttonStyle = mainWindow.getComputedStyle(button);
		const backdropStyle = mainWindow.getComputedStyle(backdrop);
		const presentation = {
			entering,
			petOutline: buttonStyle.outlineStyle,
			petBorder: buttonStyle.borderWidth,
			backdropOpacity: backdropStyle.opacity,
			backdropPointerEvents: backdropStyle.pointerEvents,
			backdropBounds: backdrop.getBoundingClientRect().toJSON(),
		};
		dispatchJumpGameKey(button, 27);
		const fadeOut = effects.getAnimations()[0];
		assert.ok(fadeOut.effect instanceof mainWindow.KeyframeEffect);
		const exiting = fadeOut.effect.getKeyframes().map(frame => Number(frame.opacity));
		fadeOut.finish();
		await waitForPetAnimation(() => !effects.isConnected);
		assert.deepStrictEqual({
			presentation, exiting, effectsRemaining: root.querySelectorAll('.chat-pet-jump-effects').length,
		}, {
			presentation: {
				entering: [0, 1], petOutline: 'none', petBorder: '0px', backdropOpacity: '1', backdropPointerEvents: 'none',
				backdropBounds: root.getBoundingClientRect().toJSON(),
			},
			exiting: [1, 0], effectsRemaining: 0,
		});
	});

	test('reduced motion skips fades and keeps normal landing behavior', async () => {
		const { root, button, secondParent } = createHostTransitionHarness(true, 'teleport', undefined, undefined, undefined, true);
		button.click();
		const effects = root.querySelector<HTMLElement>('.chat-pet-jump-effects')!;
		const entryAnimations = effects.getAnimations().length;
		await fallInJumpGame(button, root);
		assert.deepStrictEqual({
			entryAnimations,
			effectsConnected: effects.isConnected,
			landingBottom: button.getBoundingClientRect().bottom,
		}, { entryAnimations: 0, effectsConnected: false, landingBottom: secondParent.getBoundingClientRect().top });
	});

	test('restarting or disposing a game clears its pending fade', () => {
		const { root, widget, button } = createHostTransitionHarness(false, 'teleport', undefined, undefined, undefined, true);
		button.click();
		const firstEffects = root.querySelector<HTMLElement>('.chat-pet-jump-effects')!;
		dispatchJumpGameKey(button, 27);
		const exiting = firstEffects.classList.contains('exiting');
		button.click();
		const restarted = { firstRemoved: !firstEffects.isConnected, effectCount: root.querySelectorAll('.chat-pet-jump-effects').length };
		dispatchJumpGameKey(button, 27);
		widget.dispose();
		assert.deepStrictEqual({
			exiting, restarted, remaining: root.querySelectorAll('.chat-pet-jump-effects').length,
		}, { exiting: true, restarted: { firstRemoved: true, effectCount: 1 }, remaining: 0 });
	});

	for (const reducedMotion of [false, true]) {
		test(`live color changes preserve the current frame and double buffering (${reducedMotion ? 'reduced motion' : 'animated'})`, async () => {
			const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
			disposables.add(toDisposable(() => clock.restore()));
			const { button, service } = createHostTransitionHarness(reducedMotion, 'teleport', '#ff8800', TestIntersectionObserver);
			const firstImage = button.querySelector<HTMLImageElement>('.chat-pet-sprite img[src]')!;
			const firstLoaded = whenSpriteLoaded(firstImage);
			await firstImage.decode();
			await firstLoaded;
			clock.tick(800);
			const activeCanvas = button.querySelector<HTMLCanvasElement>('.chat-pet-sprite:not(.hidden) canvas')!;
			const expected = mainWindow.document.createElement('canvas');
			expected.width = expected.height = 96;
			const expectedContext = expected.getContext('2d')!;
			service.setColor('#12abcd');
			expectedContext.drawImage(getChatPetColoredSprite(firstImage, '#12abcd'), (reducedMotion ? 0 : 20) * 96, 0, 96, 96, 0, 0, 96, 96);
			assert.strictEqual(activeCanvas.toDataURL(), expected.toDataURL(), 'Recolor the current frame rather than restarting at frame zero');
			const previousFrame = activeCanvas.toDataURL();
			service.setColor('insiders');
			assert.strictEqual(activeCanvas.toDataURL(), previousFrame, 'Keep the previous composite until the new variant loads');
			const insiders = button.querySelector<HTMLImageElement>('.chat-pet-sprite.hidden img[src*="insiders"]')!;
			const insidersLoaded = whenSpriteLoaded(insiders);
			await insiders.decode();
			await insidersLoaded;
			assert.ok(insiders.parentElement?.classList.contains('hidden') === false);
			service.setColor('#12abcd');
			const immediateCanvas = insiders.parentElement!.querySelector<HTMLCanvasElement>('canvas')!;
			expectedContext.clearRect(0, 0, 96, 96);
			expectedContext.drawImage(getChatPetColoredSprite(insiders, '#12abcd'), 0, 0, 96, 96, 0, 0, 96, 96);
			assert.strictEqual(immediateCanvas.toDataURL(), expected.toDataURL(), 'Recolor the currently displayed Insiders sheet while Stable loads');
		});
	}

	test('coalesced idle poses preserve every source pixel, rig frame, and cycle boundary in both variants', async () => {
		const results = [];
		for (const variant of ['stable', 'insiders'] as const) {
			for (const state of ['idle', 'rendering', 'achievementUnlocked'] as const) {
				const source = getChatPetSpriteSources(variant)[state].animated;
				const image = mainWindow.document.createElement('img');
				image.src = source.url;
				await image.decode();
				const canvas = mainWindow.document.createElement('canvas');
				canvas.width = source.frameWidth;
				canvas.height = source.frameHeight ?? 96;
				const context = canvas.getContext('2d', { willReadFrequently: true })!;
				const pixels: Uint8ClampedArray[] = [];
				for (let index = 0; index < source.frameCount; index++) {
					context.clearRect(0, 0, canvas.width, canvas.height);
					context.drawImage(image, index * canvas.width, 0, canvas.width, canvas.height, 0, 0, canvas.width, canvas.height);
					pixels.push(context.getImageData(0, 0, canvas.width, canvas.height).data);
				}
				results.push({
					variant, state,
					dimensionsValid: hasChatPetBodyImageDimensions(image, canvas.width, canvas.height, source.frameCount),
					durations: source.frameDurations,
					sourceFrames: source.frameIndices,
					equivalent: pixels.every((frame, index) => {
						const representative = index < 20 ? 0 : 20;
						return frame.every((value, pixel) => value === pixels[representative][pixel])
							&& JSON.stringify(getChatPetAccessoryRigFrame(state, index)) === JSON.stringify(getChatPetAccessoryRigFrame(state, representative));
					}),
					boundaries: [0, 799, 800, 1_999, 2_000].map(time => {
						const frame = getChatPetAnimationFrame(source.frameDurations, time, source.iterations);
						return source.frameIndices?.[frame.frameIndex];
					}),
				});
			}
		}
		assert.deepStrictEqual(results, (['stable', 'insiders'] as const).flatMap(variant =>
			(['idle', 'rendering', 'achievementUnlocked'] as const).map(state => ({
				variant, state, dimensionsValid: true, durations: [800, 1_200],
				sourceFrames: [0, 20], equivalent: true, boundaries: [0, 0, 20, 20, 0],
			}))));
	});

	test('schedules only distinct poses, pauses invisible sprites, and resumes eyes at the body phase', async () => {
		const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
		disposables.add(toDisposable(() => clock.restore()));
		let visibilityObserver: TestIntersectionObserver | undefined;
		class VisibilityObserver extends TestIntersectionObserver {
			constructor(callback: IntersectionObserverCallback) {
				super(callback);
				visibilityObserver = this;
			}
		}
		const { button, widget, service } = createHostTransitionHarness(false, 'teleport', 'stable', VisibilityObserver);
		await button.querySelector<HTMLImageElement>('.chat-pet-sprite img[src]')!.decode();
		await Promise.resolve();
		const canvas = button.querySelector<HTMLCanvasElement>('.chat-pet-sprite:not(.hidden) canvas')!;
		const draws = sinon.spy(canvas.getContext('2d')!, 'drawImage');
		const eyes = button.querySelector('.chat-pet-eyes')!;
		const snapshots: { draws: number; lowered: boolean; paused: boolean }[] = [];
		const record = () => snapshots.push({
			draws: draws.callCount,
			lowered: eyes.classList.contains('bobbed'),
			paused: button.classList.contains('animation-paused'),
		});
		clock.tick(799);
		record();
		clock.tick(1);
		record();
		assert.ok(visibilityObserver);
		visibilityObserver.setVisible(false);
		clock.tick(1_200);
		record();
		visibilityObserver.setVisible(true);
		record();
		visibilityObserver.setVisible(false);
		service.toggle();
		const disabledWhileHidden = button.classList.contains('hidden') && button.tabIndex === -1;
		widget.dispose();
		clock.tick(4_000);
		assert.deepStrictEqual({ snapshots, disabledWhileHidden, drawsAfterDisposal: draws.callCount }, {
			snapshots: [
				{ draws: 0, lowered: false, paused: false },
				{ draws: 1, lowered: true, paused: false },
				{ draws: 1, lowered: true, paused: true },
				{ draws: 2, lowered: false, paused: false },
			],
			disabledWhileHidden: true,
			drawsAfterDisposal: 2,
		});
	});

	test('does not rewrite pupils or redraw an accessory when the quantized gaze is unchanged', async () => {
		const { button, service, widget } = createHostTransitionHarness(true, 'teleport', 'stable', TestIntersectionObserver);
		service.unlockAchievement(getChatPetAchievementForAccessory(ChatPetAccessoryIds.TopHatMonocle).id);
		service.setAccessory(ChatPetAccessoryIds.TopHatMonocle);
		await waitForPetAnimation(() => !button.querySelector('.chat-pet-eye-accessory')!.classList.contains('hidden'));
		const canvas = button.querySelector<HTMLCanvasElement>('.chat-pet-eye-accessory-canvas')!;
		const draws = sinon.spy(canvas.getContext('2d')!, 'drawImage');
		let mutations = 0;
		const observer = new mainWindow.MutationObserver(records => mutations += records.length);
		disposables.add(toDisposable(() => observer.disconnect()));
		for (const pupil of button.querySelectorAll('.chat-pet-pupil')) {
			observer.observe(pupil, { attributes: true, attributeFilter: ['style'] });
		}
		const bounds = button.getBoundingClientRect();
		const move = async (x: number) => {
			mainWindow.document.dispatchEvent(new mainWindow.PointerEvent('pointermove', {
				clientX: x, clientY: bounds.top + bounds.height / 2, bubbles: true,
			}));
			await new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => resolve()));
			mutations += observer.takeRecords().length;
		};
		await move(bounds.left - 100);
		draws.resetHistory();
		mutations = 0;
		await move(bounds.left - 90);
		const unchanged = { mutations, draws: draws.callCount };
		await move(bounds.right + 100);
		const changed = { mutations: mutations > 0, redrawn: draws.called, facing: button.dataset.facing };
		const transientState = Reflect.get(widget, '_transientState');
		transientState.set('cool', undefined);
		await waitForPetAnimation(() => button.dataset.state === 'cool');
		await move(bounds.left + bounds.width / 2);
		transientState.set(undefined, undefined);
		await waitForPetAnimation(() => button.querySelector('.chat-pet-eyes')!.classList.contains('tracking'));
		await new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => resolve()));
		assert.deepStrictEqual({
			unchanged,
			changed,
			afterFixedEyeState: [...button.querySelectorAll<HTMLElement>('.chat-pet-pupil')].map(pupil => pupil.style.transform),
		}, {
			unchanged: { mutations: 0, draws: 0 },
			changed: { mutations: true, redrawn: true, facing: 'right' },
			afterFixedEyeState: ['translate(0px, 0px)', 'translate(0px, 0px)'],
		});
	});

	test('shows the propeller as a separate layer only while the propeller hat is equipped', async () => {
		const { button, service } = createHostTransitionHarness(true, 'teleport', 'stable', TestIntersectionObserver);
		service.unlockAchievement(getChatPetAchievementForAccessory(ChatPetAccessoryIds.PropellerHat).id);
		service.setAccessory(ChatPetAccessoryIds.PropellerHat);
		await waitForPetAnimation(() => !button.querySelector('.chat-pet-propeller')!.classList.contains('hidden'));
		const propeller = button.querySelector<HTMLCanvasElement>('.chat-pet-propeller-canvas')!;
		const context = propeller.getContext('2d')!;
		const hasRotorPixels = [...context.getImageData(0, 0, propeller.width, propeller.height).data].some((value, index) => index % 4 === 3 && value > 0);
		const equipped = { dataset: button.dataset.propeller, visible: !propeller.parentElement!.classList.contains('hidden'), hasRotorPixels };
		service.setAccessory(undefined);
		await waitForPetAnimation(() => button.querySelector('.chat-pet-propeller')!.classList.contains('hidden'));
		assert.deepStrictEqual(equipped, { dataset: 'true', visible: true, hasRotorPixels: true });
		assert.strictEqual(button.dataset.propeller, 'false');
	});

	test('mirrors the propeller when its rig frame mirrors head accessories', async () => {
		const { button, service } = createHostTransitionHarness(true, 'teleport', 'stable', TestIntersectionObserver);
		service.unlockAchievement(getChatPetAchievementForAccessory(ChatPetAccessoryIds.PropellerHat).id);
		service.setAccessory(ChatPetAccessoryIds.PropellerHat);
		await waitForPetAnimation(() => !button.querySelector('.chat-pet-propeller')!.classList.contains('hidden'));
		const accessoryImage = [...button.querySelectorAll<HTMLImageElement>('img')].find(image => image.naturalWidth === 384 && image.naturalHeight === 288);
		assert.ok(accessoryImage);
		const createRotorPixels = (frameIndex: number) => {
			const canvas = mainWindow.document.createElement('canvas');
			canvas.width = 96;
			canvas.height = 96;
			const context = canvas.getContext('2d')!;
			drawChatPetPropeller(context, accessoryImage, 'worry', frameIndex);
			return context.getImageData(0, 0, canvas.width, canvas.height).data;
		};
		const source = createRotorPixels(0);
		const mirrored = createRotorPixels(1);
		const expected = new Uint8ClampedArray(source.length);
		for (let y = 0; y < 96; y++) {
			for (let x = 0; x < 96; x++) {
				const sourceOffset = (y * 96 + x) * 4;
				const targetOffset = (y * 96 + 95 - x) * 4;
				expected.set(source.subarray(sourceOffset, sourceOffset + 4), targetOffset);
			}
		}
		assert.deepStrictEqual([...mirrored], [...expected]);
	});

	test('clears the propeller in canonical coordinates before facing reflection', async () => {
		const { button, service } = createHostTransitionHarness(true, 'teleport', 'stable', TestIntersectionObserver);
		service.unlockAchievement(getChatPetAchievementForAccessory(ChatPetAccessoryIds.PropellerHat).id);
		service.setAccessory(ChatPetAccessoryIds.PropellerHat);
		await waitForPetAnimation(() => !button.querySelector('.chat-pet-propeller')!.classList.contains('hidden'));
		const bodyImage = button.querySelector<HTMLImageElement>('.chat-pet-sprite img[src]')!;
		const accessoryImage = [...button.querySelectorAll<HTMLImageElement>('img')].find(image => image.naturalWidth === 384 && image.naturalHeight === 288);
		assert.ok(accessoryImage);
		const canvas = mainWindow.document.createElement('canvas');
		canvas.width = 168;
		canvas.height = 96;
		const context = canvas.getContext('2d')!;
		const clearRect = sinon.spy(context, 'clearRect');
		const draw = (fixedOrientationDecorations?: readonly IChatPetFixedOrientationDecoration[]) => {
			drawChatPetComposite(context, bodyImage, accessoryImage, 0, 0, 168, 96, 'left', 'painting', fixedOrientationDecorations, false, true, false, undefined, true);
			return clearRect.getCalls().slice(-1)[0].args;
		};
		const fixedOrientationDecorations = [{ frameBounds: [[0, 0, 1, 1] as const], sourceFrame: 0 }] as const;
		const maskCalls = [
			draw(),
			draw(fixedOrientationDecorations),
		];
		const bounds = getChatPetPropellerBounds('painting', 0)!;
		assert.deepStrictEqual(maskCalls, [
			[bounds.x, bounds.y, bounds.width, bounds.height],
			[168 - bounds.x - bounds.width, bounds.y, bounds.width, bounds.height],
		]);
	});

	test('restarts the propeller pose for repeated yapping in both facing directions', async () => {
		const { button } = createHostTransitionHarness(false, 'teleport', 'stable', TestIntersectionObserver, undefined, false, service => {
			service.unlockAchievement(getChatPetAchievementForAccessory(ChatPetAccessoryIds.PropellerHat).id);
			service.setAccessory(ChatPetAccessoryIds.PropellerHat);
		});
		await waitForPetAnimation(() => !button.querySelector('.chat-pet-propeller')!.classList.contains('hidden'));
		const pose = button.querySelector<HTMLElement>('.chat-pet-propeller-pose')!;
		const propeller = button.querySelector<HTMLElement>('.chat-pet-propeller')!;
		const random = sinon.stub(Math, 'random').returns(0.01);
		const click = () => button.dispatchEvent(new mainWindow.MouseEvent('click', { bubbles: true }));
		click();
		await waitForPetAnimation(() => button.dataset.state === 'yapping');
		const firstSprite = button.querySelector('.chat-pet-sprite:not(.hidden)')!;
		const firstAnimation = pose.getAnimations()[0];
		assert.ok(firstAnimation);
		// Seek rather than wait: an animation's time does not advance until the browser renders a frame.
		const firstAnimationTime = 240;
		firstAnimation.currentTime = firstAnimationTime;
		click();
		await waitForPetAnimation(() => button.dataset.state === 'yapping' && button.querySelector('.chat-pet-sprite:not(.hidden)') !== firstSprite);
		const restartedAnimationTime = Number(pose.getAnimations()[0]?.currentTime);
		const spriteCanvas = button.querySelector<HTMLCanvasElement>('.chat-pet-sprite:not(.hidden) .chat-pet-canvas')!;
		const readFacingTransforms = (facing: 'left' | 'right') => {
			button.dataset.facing = facing;
			return [
				mainWindow.getComputedStyle(spriteCanvas).transform,
				mainWindow.getComputedStyle(propeller).transform,
			];
		};
		const rightFacingTransforms = readFacingTransforms('right');
		const leftFacingTransforms = readFacingTransforms('left');
		random.restore();
		assert.deepStrictEqual({
			animationRestarted: restartedAnimationTime < firstAnimationTime,
			rightFacingTransforms,
			leftFacingTransformsMatch: leftFacingTransforms[0] === leftFacingTransforms[1],
			facingChangesTransform: leftFacingTransforms[0] !== rightFacingTransforms[0],
			poseWrapsFacingLayer: propeller.parentElement === pose,
		}, {
			animationRestarted: true,
			rightFacingTransforms: ['none', 'none'],
			leftFacingTransformsMatch: true,
			facingChangesTransform: true,
			poseWrapsFacingLayer: true,
		});
	});

	test('moves the pet without reading its changed bounds and commits the translated release position', async () => {
		const { root, button } = createHostTransitionHarness(true, 'teleport', 'stable', TestIntersectionObserver);
		root.classList.add('monaco-workbench', 'monaco-reduce-motion');
		await button.querySelector<HTMLImageElement>('.chat-pet-sprite img[src]')!.decode();
		await new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => resolve()));
		const initial = button.getBoundingClientRect();
		const startLeft = Number.parseFloat(button.style.left);
		sinon.stub(button, 'setPointerCapture').throws(new Error('Synthetic pointer events do not establish pointer capture'));
		const move = (distance: number) => mainWindow.dispatchEvent(new mainWindow.PointerEvent('pointermove', {
			clientX: initial.left + 24 - distance,
			clientY: initial.top + 24 - distance,
			buttons: 1, pointerId: 1, bubbles: true,
		}));
		button.dispatchEvent(new mainWindow.PointerEvent('pointerdown', {
			clientX: initial.left + 24, clientY: initial.top + 24,
			button: 0, buttons: 1, pointerId: 1, bubbles: true,
		}));
		move(10);
		await new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => resolve()));
		const enter = new mainWindow.KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true });
		Object.defineProperty(enter, 'keyCode', { value: 13 });
		button.dispatchEvent(enter);
		const movementReads = sinon.spy(root, 'getBoundingClientRect');
		const buttonReads = sinon.spy(button, 'getBoundingClientRect');
		move(20);
		move(30);
		move(40);
		const beforeFrame = button.getBoundingClientRect().left;
		buttonReads.resetHistory();
		await new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => resolve()));
		const afterFrame = { movementReads: movementReads.callCount, buttonReads: buttonReads.callCount, left: button.getBoundingClientRect().left };
		move(50);
		mainWindow.dispatchEvent(new mainWindow.PointerEvent('pointerup', { button: 0, buttons: 0, pointerId: 1 }));
		assert.deepStrictEqual({
			beforeFrame, afterFrame, afterRelease: Number.parseFloat(button.style.left),
			afterReleaseBounds: button.getBoundingClientRect().left,
			afterReleaseTranslation: button.style.translate,
		}, {
			beforeFrame: initial.left - 40,
			afterFrame: { left: initial.left - 40, movementReads: 3, buttonReads: 0 },
			afterRelease: startLeft - 50,
			afterReleaseBounds: initial.left - 50,
			afterReleaseTranslation: '',
		});
	});

	for (const reducedMotion of [false, true]) {
		test(`lands on raised surfaces only by collision and falls when support disappears (reduced motion: ${reducedMotion})`, async () => {
			const root = mainWindow.document.createElement('div');
			root.style.cssText = 'position:fixed;left:0;top:0;width:400px;height:300px';
			const parent = mainWindow.document.createElement('div');
			parent.style.cssText = 'position:absolute;inset:0';
			const raised = mainWindow.document.createElement('div');
			raised.style.cssText = 'position:absolute;left:100px;top:100px;width:160px;height:30px';
			const input = mainWindow.document.createElement('div');
			input.style.cssText = 'position:absolute;left:0;top:200px;width:400px;height:50px';
			parent.append(raised, input);
			root.append(parent);
			mainWindow.document.body.append(root);
			disposables.add(toDisposable(() => root.remove()));
			const platformChanged = disposables.add(new Emitter<void>());
			const platformAt = (petCenterX: number | undefined, includeRaised: boolean) => {
				const raisedBounds = raised.getBoundingClientRect();
				if (includeRaised && petCenterX !== undefined && !raised.hidden && petCenterX >= raisedBounds.left && petCenterX <= raisedBounds.right) {
					return { top: raisedBounds.top, element: raised };
				}
				return { top: input.getBoundingClientRect().top, element: input };
			};
			const service = disposables.add(new ChatPetService(disposables.add(new TestStorageService()), new TestTelemetryService(), new NullLogService(), editorWindowEnvironment));
			service.setHorizontalPosition({ edge: 'left', inset: 156 });
			service.toggle();
			disposables.add(new ChatPetWidget(
				{
					...createPetHost(parent, input, root),
					getPlatformTop: petCenterX => platformAt(petCenterX, true).top,
					getPlatforms: () => [input, ...(raised.hidden ? [] : [raised])].map(element => {
						const bounds = element.getBoundingClientRect();
						return { left: bounds.left, right: bounds.right, top: bounds.top, element, isDefault: element === input };
					}),
					onDidChangePlatform: platformChanged.event,
				},
				undefined,
				service,
				new class extends TestAccessibilityService {
					override isMotionReduced(): boolean { return reducedMotion; }
				}(),
				new class extends mock<IContextMenuService>() { }(),
				new class extends mock<ICommandService>() { }(),
				new NullLogService(),
				new class extends mock<IHostService>() {
					override readonly hasFocus = true;
					override readonly onDidChangeFocus = Event.None;
					override readonly onDidChangeActiveWindow = Event.None;
				}(),
				workbenchInstantiationService(undefined, disposables),
			));
			const button = parent.querySelector<HTMLElement>('.chat-pet-button');
			assert.ok(button);
			button.classList.remove('entering');
			const inputTop = input.getBoundingClientRect().top;
			const raisedTop = raised.getBoundingClientRect().top;
			const initialBottom = button.getBoundingClientRect().bottom;
			platformChanged.fire();
			const afterRaisedPlatformChange = button.getBoundingClientRect().bottom;

			sinon.stub(button, 'setPointerCapture').throws(new Error('Synthetic pointer events do not establish pointer capture'));
			const waitForLanding = async () => {
				const bottoms = [button.getBoundingClientRect().bottom];
				for (let frame = 0; button.classList.contains('throwing') && frame < 180; frame++) {
					await new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => resolve()));
					bottoms.push(button.getBoundingClientRect().bottom);
				}
				assert.ok(!button.classList.contains('throwing'), 'The fall must reach a collision');
				assert.ok(bottoms.every((bottom, i) => i === 0 || bottom >= bottoms[i - 1] - 0.5), 'Falling must never snap upward at the landing');
				if (!reducedMotion) {
					assert.ok(bottoms.some(bottom => bottom > bottoms[0] + 1 && bottom < bottoms[bottoms.length - 1] - 1), 'Normal motion must render intermediate gravity positions');
				}
				return bottoms[bottoms.length - 1];
			};
			const drop = async (bottom: number) => {
				const start = button.getBoundingClientRect();
				button.dispatchEvent(new mainWindow.PointerEvent('pointerdown', {
					clientX: start.left + start.width / 2,
					clientY: start.top + start.height / 2,
					button: 0,
					buttons: 1,
					pointerId: 1,
					bubbles: true,
				}));
				mainWindow.dispatchEvent(new mainWindow.PointerEvent('pointermove', {
					clientX: start.left + start.width / 2,
					clientY: bottom - start.height / 2,
					buttons: 1,
					pointerId: 1,
					bubbles: true,
				}));
				await timeout(100);
				mainWindow.dispatchEvent(new mainWindow.PointerEvent('pointerup', { button: 0, buttons: 0, pointerId: 1 }));
				return waitForLanding();
			};
			const releasedBelowRaisedSurface = await drop(raisedTop + 25);
			await drop(raisedTop - 20);
			const afterCollision = button.getBoundingClientRect().bottom;
			raised.hidden = true;
			platformChanged.fire();
			const afterSupportHidden = await waitForLanding();

			assert.deepStrictEqual({
				initialBottom,
				afterRaisedPlatformChange,
				releasedBelowRaisedSurface,
				afterCollision,
				afterSupportHidden,
			}, {
				initialBottom: inputTop,
				afterRaisedPlatformChange: inputTop,
				releasedBelowRaisedSurface: inputTop,
				afterCollision: raisedTop,
				afterSupportHidden: inputTop,
			});
		});
	}

	/**
	 * A chat whose input part grows upwards when a surface shows above the input. Like the chat
	 * widget, the transcript is only resized afterwards, so `show` reports the layout to the pet
	 * while the taller input part still hangs below its final position.
	 */
	function createInputStackHarness(motionReduced: boolean, startOnLedge = false) {
		const view = mainWindow.document.createElement('div');
		// The workbench defines the size token that the jump's apex is measured in.
		view.style.cssText = 'position:fixed;left:0;top:0;width:400px;height:400px;overflow:hidden;--vscode-spacing-size80:8px';
		const list = mainWindow.document.createElement('div');
		list.style.height = '324px';
		const inputPart = mainWindow.document.createElement('div');
		inputPart.style.cssText = 'display:flex;flex-direction:column;gap:8px;padding:8px';
		const upperSurface = mainWindow.document.createElement('div');
		upperSurface.style.cssText = 'height:40px;display:none';
		const lowerSurface = mainWindow.document.createElement('div');
		lowerSurface.style.cssText = 'height:60px;display:none';
		const input = mainWindow.document.createElement('div');
		input.style.height = '60px';
		// Floats above the input part like a pill, so it is no part of the stack.
		const ledge = mainWindow.document.createElement('div');
		ledge.style.cssText = `position:absolute;left:100px;bottom:100%;width:160px;height:24px;display:${startOnLedge ? 'block' : 'none'}`;
		inputPart.append(upperSurface, lowerSurface, input, ledge);
		view.append(list, inputPart);
		mainWindow.document.body.append(view);
		disposables.add(toDisposable(() => view.remove()));
		let layout = () => { };
		class TestResizeObserver implements ResizeObserver {
			constructor(callback: ResizeObserverCallback) { layout = () => callback([], this); }
			observe(): void { }
			unobserve(): void { }
			disconnect(): void { }
		}
		const service = disposables.add(new ChatPetService(disposables.add(new TestStorageService()), new TestTelemetryService(), new NullLogService(), editorWindowEnvironment));
		service.setHorizontalPosition({ edge: 'left', inset: 156 });
		service.toggle();
		disposables.add(new ChatPetWidget(
			{
				...createPetHost(inputPart, input, view),
				getPlatforms: () => {
					const ledgeBounds = ledge.getBoundingClientRect();
					return [
						getChatPetStackPlatform(inputPart, input),
						...(ledgeBounds.height > 0 ? [{ left: ledgeBounds.left, right: ledgeBounds.right, top: ledgeBounds.top, element: ledge, isDefault: true }] : []),
					];
				},
			},
			{ resizeObserverCtor: TestResizeObserver },
			service,
			new class extends TestAccessibilityService {
				override isMotionReduced(): boolean { return motionReduced; }
			}(),
			new class extends mock<IContextMenuService>() { }(),
			new class extends mock<ICommandService>() { }(),
			new NullLogService(),
			new class extends mock<IHostService>() {
				override readonly hasFocus = true;
				override readonly onDidChangeFocus = Event.None;
				override readonly onDidChangeActiveWindow = Event.None;
			}(),
			workbenchInstantiationService(undefined, disposables),
		));
		const button = inputPart.querySelector<HTMLElement>('.chat-pet-button')!;
		button.classList.remove('entering');
		return {
			button, upperSurface, lowerSurface, input, ledge,
			show: (surface: HTMLElement) => {
				surface.style.display = '';
				ledge.style.display = 'none';
				layout();
				list.style.height = `${view.clientHeight - inputPart.offsetHeight}px`;
			},
		};
	}

	for (const reducedMotion of [false, true]) {
		test(`jumps onto surfaces that show above the input instead of falling off (reduced motion: ${reducedMotion})`, async () => {
			const { button, upperSurface, lowerSurface, input, show } = createInputStackHarness(reducedMotion);
			show(lowerSurface);
			show(upperSurface);
			const startedAt = button.getBoundingClientRect().bottom;
			const jumped = button.classList.contains('surface-jump');
			const fell = button.classList.contains('throwing');
			const travel = button.getAnimations().find(animation => animation.effect instanceof mainWindow.KeyframeEffect && animation.effect.getKeyframes().some(frame => frame.translate !== undefined));
			await waitForPetAnimation(() => !button.classList.contains('surface-jump'));

			assert.deepStrictEqual({
				startedAt,
				jumped,
				travelDuration: travel?.effect?.getTiming().duration,
				landedAt: button.getBoundingClientRect().bottom,
				fellOff: fell || button.classList.contains('throwing') || button.classList.contains('hidden'),
			}, {
				startedAt: (reducedMotion ? upperSurface : input).getBoundingClientRect().top,
				jumped: !reducedMotion,
				// The travel is timed to the jump sprite, which leaps and lands within it.
				travelDuration: reducedMotion ? undefined : getChatPetFrameDurations('jump').reduce((total, duration) => total + duration, 0),
				landedAt: upperSurface.getBoundingClientRect().top,
				fellOff: false,
			});
		});
	}

	for (const [phase, elapsed] of [['in the air', 300], ['after landing', 500]] as const) {
		test(`stays where it is drawn when another surface shows ${phase} during a jump, then jumps onto it`, async () => {
			const { button, upperSurface, lowerSurface, show } = createInputStackHarness(false);
			let jumps = 0;
			button.addEventListener('animationstart', event => jumps += event.animationName === 'chat-pet-surface-jump' ? 1 : 0);
			show(lowerSurface);
			const travel = button.getAnimations().find(animation => animation.effect instanceof mainWindow.KeyframeEffect && animation.effect.getKeyframes().some(frame => frame.translate !== undefined));
			travel!.currentTime = elapsed;
			const drawnAt = button.getBoundingClientRect().bottom;
			show(upperSurface);
			const moved = Math.abs(button.getBoundingClientRect().bottom - drawnAt) > 0.5;
			await waitForPetAnimation(() => !button.classList.contains('surface-jump'));

			assert.deepStrictEqual({
				moved,
				jumps,
				landedAt: button.getBoundingClientRect().bottom,
				fellOff: button.classList.contains('throwing') || button.classList.contains('hidden'),
			}, {
				moved: false,
				jumps: 2,
				landedAt: upperSurface.getBoundingClientRect().top,
				fellOff: false,
			});
		});
	}

	test('lands on the surface below when a fall starts before the chat is laid out again', async () => {
		const { button, lowerSurface, ledge, show } = createInputStackHarness(false, true);
		const startedOnLedge = button.getBoundingClientRect().bottom === ledge.getBoundingClientRect().top;
		show(lowerSurface);
		const fell = button.classList.contains('throwing');
		let respawned = false;
		for (let frame = 0; button.classList.contains('throwing') && frame < 180; frame++) {
			await new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => resolve()));
			respawned ||= button.classList.contains('hidden');
		}

		assert.deepStrictEqual({ startedOnLedge, fell, respawned, landedAt: button.getBoundingClientRect().bottom }, {
			startedOnLedge: true,
			fell: true,
			respawned: false,
			landedAt: lowerSurface.getBoundingClientRect().top,
		});
	});

	test('continues falling under gravity at the throw time limit instead of teleporting to a platform', async () => {
		await new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => resolve()));
		// eslint-disable-next-line local/code-no-unrestricted-fake-timers -- Physics needs deterministic frames; teardown disposes the widget and drains shared RAF before restore.
		const clock = sinon.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
		const { root, firstParent, button, layout, setReducedMotion } = createHostTransitionHarness(true);
		disposables.add(toDisposable(() => {
			try {
				clock.runToFrame();
			} finally {
				clock.restore();
			}
		}));
		root.style.height = '31000px';
		firstParent.style.top = '30000px';
		layout();
		setReducedMotion(false);
		sinon.stub(button, 'setPointerCapture').throws(new Error('Synthetic pointer events do not establish pointer capture'));
		const bounds = button.getBoundingClientRect();
		button.dispatchEvent(new mainWindow.PointerEvent('pointerdown', {
			clientX: bounds.left + 24, clientY: bounds.top + 24,
			button: 0, buttons: 1, pointerId: 1, bubbles: true,
		}));
		mainWindow.dispatchEvent(new mainWindow.PointerEvent('pointermove', {
			clientX: bounds.left + 24, clientY: 500 - 24,
			buttons: 1, pointerId: 1, bubbles: true,
		}));
		clock.tick(100);
		mainWindow.dispatchEvent(new mainWindow.PointerEvent('pointerup', { button: 0, buttons: 0, pointerId: 1 }));
		clock.tick(4100);
		const bottomAtLimit = button.getBoundingClientRect().bottom;
		const airborneAtLimit = button.classList.contains('throwing');
		clock.tick(3000);
		assert.deepStrictEqual({
			airborneAtLimit,
			progressedWithoutTeleporting: bottomAtLimit > 10000 && bottomAtLimit < 20000,
			landedBottom: button.getBoundingClientRect().bottom,
			airborneAfterLanding: button.classList.contains('throwing'),
		}, {
			airborneAtLimit: true,
			progressedWithoutTeleporting: true,
			landedBottom: 30000,
			airborneAfterLanding: false,
		});
	});

	test('falls and respawns when its host moves during a drop', async () => {
		await new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => resolve()));
		// eslint-disable-next-line local/code-no-unrestricted-fake-timers -- Physics needs deterministic frames; teardown disposes the widget and drains shared RAF before restore.
		const clock = sinon.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
		const { root, firstParent, button, layout } = createHostTransitionHarness(false);
		disposables.add(toDisposable(() => {
			try {
				clock.runToFrame();
			} finally {
				clock.restore();
			}
		}));
		firstParent.style.left = '20px';
		firstParent.style.width = '760px';
		layout();
		sinon.stub(button, 'setPointerCapture').throws(new Error('Synthetic pointer events do not establish pointer capture'));
		const initial = button.getBoundingClientRect();
		const inputBounds = firstParent.getBoundingClientRect();
		const pointerX = root.getBoundingClientRect().right - initial.width / 2;
		const pointerY = inputBounds.top + initial.height / 2;
		button.dispatchEvent(new mainWindow.PointerEvent('pointerdown', {
			clientX: initial.left + initial.width / 2, clientY: initial.top + initial.height / 2,
			button: 0, buttons: 1, pointerId: 1, bubbles: true,
		}));
		mainWindow.dispatchEvent(new mainWindow.PointerEvent('pointermove', {
			clientX: pointerX, clientY: pointerY,
			buttons: 1, pointerId: 1, bubbles: true,
		}));
		clock.tick(100);
		firstParent.style.left = '22px';
		mainWindow.dispatchEvent(new mainWindow.PointerEvent('pointerup', {
			clientX: pointerX + 2, clientY: pointerY,
			button: 0, buttons: 0, pointerId: 1, bubbles: true,
		}));
		clock.tick(400);
		const fellBelowInput = button.getBoundingClientRect().top > inputBounds.bottom;
		clock.tick(4_000);

		const bounds = button.getBoundingClientRect();
		assert.deepStrictEqual({
			fellBelowInput,
			airborne: button.classList.contains('throwing'),
			left: bounds.left,
			bottom: bounds.bottom,
		}, {
			fellBelowInput: true,
			airborne: false,
			left: initial.left + 2,
			bottom: inputBounds.top,
		});
	});

	test('migrates proportional positions to stable nearest-edge anchors', () => {
		const parent = mainWindow.document.createElement('div');
		parent.style.cssText = 'position:fixed;left:0;top:0;width:400px;height:240px';
		const input = mainWindow.document.createElement('div');
		input.style.cssText = 'position:absolute;left:0;top:160px;width:400px;height:60px';
		parent.append(input);
		mainWindow.document.body.append(parent);
		disposables.add(toDisposable(() => parent.remove()));
		let layout = () => { };
		class TestResizeObserver implements ResizeObserver {
			constructor(callback: ResizeObserverCallback) { layout = () => callback([], this); }
			observe(): void { }
			unobserve(): void { }
			disconnect(): void { }
		}
		const service = disposables.add(new ChatPetService(disposables.add(new TestStorageService()), new TestTelemetryService(), new NullLogService(), editorWindowEnvironment));
		service.setHorizontalPosition(0.3);
		service.toggle();
		disposables.add(new ChatPetWidget(
			createPetHost(parent, input, parent),
			{ resizeObserverCtor: TestResizeObserver },
			service,
			new TestAccessibilityService(),
			new class extends mock<IContextMenuService>() { }(),
			new class extends mock<ICommandService>() { }(),
			new NullLogService(),
			new class extends mock<IHostService>() {
				override readonly hasFocus = true;
				override readonly onDidChangeFocus = Event.None;
				override readonly onDidChangeActiveWindow = Event.None;
			}(),
			workbenchInstantiationService(undefined, disposables),
		));
		const button = parent.querySelector<HTMLElement>('.chat-pet-button');
		assert.ok(button);
		const before = Number.parseFloat(button.style.left);
		const migratedPosition = service.horizontalPosition.get();
		parent.style.width = '600px';
		input.style.width = '600px';
		layout();

		assert.deepStrictEqual({
			before,
			migratedPosition,
			afterResize: Number.parseFloat(button.style.left),
		}, {
			before: 105.6,
			migratedPosition: { edge: 'left', inset: 105.6 },
			afterResize: 105.6,
		});
	});

	test('reports platform occupation only while the pet is resting', async () => {
		const occupations: Array<'occupied' | 'clear'> = [];
		const { button } = createHostTransitionHarness(true, 'teleport', undefined, TestIntersectionObserver, occupation => occupations.push(occupation ? 'occupied' : 'clear'));
		await button.querySelector<HTMLImageElement>('.chat-pet-sprite img[src]')!.decode();
		await new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => resolve()));
		const initial = button.getBoundingClientRect();
		const beforeDrag = occupations.at(-1);
		sinon.stub(button, 'setPointerCapture').throws(new Error('Synthetic pointer events do not establish pointer capture'));
		button.dispatchEvent(new mainWindow.PointerEvent('pointerdown', {
			clientX: initial.left + 24, clientY: initial.top + 24,
			button: 0, buttons: 1, pointerId: 1, bubbles: true,
		}));
		mainWindow.dispatchEvent(new mainWindow.PointerEvent('pointermove', {
			clientX: initial.left + 34, clientY: initial.top + 24,
			buttons: 1, pointerId: 1, bubbles: true,
		}));
		const whileDragging = occupations.at(-1);
		mainWindow.dispatchEvent(new mainWindow.PointerEvent('pointerup', { button: 0, buttons: 0, pointerId: 1 }));

		assert.deepStrictEqual({
			initial: beforeDrag,
			whileDragging,
			afterLanding: occupations.at(-1),
		}, {
			initial: 'occupied',
			whileDragging: 'clear',
			afterLanding: 'occupied',
		});
	});

	test('runs one timed hop for a single key press', () => {
		const clock = sinon.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
		const { controller, events } = createHopHarness();
		disposables.add(toDisposable(() => controller.dispose()));
		controller.request(1, false);
		clock.tick(299);
		clock.tick(1);
		clock.tick(300);
		controller.onAnimationComplete();
		clock.tick(1_000);

		assert.deepStrictEqual(events, [
			'direction:1',
			'request',
			'start',
			'move:24:72',
		]);
	});

	test('constructs body, eyes, propeller, and eye accessory layers in rendering order', () => {
		const parent = mainWindow.document.createElement('div');
		const dragBounds = mainWindow.document.createElement('div');
		const movementBounds = mainWindow.document.createElement('div');
		mainWindow.document.body.append(parent, dragBounds, movementBounds);
		disposables.add(toDisposable(() => {
			parent.remove();
			dragBounds.remove();
			movementBounds.remove();
		}));
		const service = disposables.add(new ChatPetService(disposables.add(new TestStorageService()), new TestTelemetryService(), new NullLogService(), editorWindowEnvironment));
		disposables.add(new ChatPetWidget(
			createPetHost(parent, dragBounds, movementBounds),
			undefined,
			service,
			new TestAccessibilityService(),
			new class extends mock<IContextMenuService>() { }(),
			new class extends mock<ICommandService>() { }(),
			new NullLogService(),
			new class extends mock<IHostService>() {
				override readonly hasFocus = true;
				override readonly onDidChangeFocus = Event.None;
				override readonly onDidChangeActiveWindow = Event.None;
			}(),
			workbenchInstantiationService(undefined, disposables),
		));
		const visual = parent.getElementsByClassName('chat-pet-visual')[0];
		const button = parent.getElementsByClassName('chat-pet-button')[0] as HTMLElement;
		button.dataset.state = 'achievementUnlocked';
		const achievementPupil = visual.getElementsByClassName('chat-pet-pupil')[0] as HTMLElement;

		assert.deepStrictEqual({
			layers: Array.from(visual.children).map(child => child.className).slice(0, 5),
			achievementPupilHeight: mainWindow.getComputedStyle(achievementPupil).height,
		}, {
			layers: ['chat-pet-sprite hidden', 'chat-pet-sprite hidden', 'chat-pet-eyes', 'chat-pet-propeller-pose', 'chat-pet-eye-accessory hidden'],
			achievementPupilHeight: '8px',
		});
	});

	test('observes layout bounds only while visible and enabled', () => {
		const observedTargets = new Set<Element>();
		class TestResizeObserver implements ResizeObserver {
			observe(target: Element): void { observedTargets.add(target); }
			unobserve(target: Element): void { observedTargets.delete(target); }
			disconnect(): void { observedTargets.clear(); }
			takeRecords(): ResizeObserverEntry[] { return []; }
		}
		const parent = mainWindow.document.createElement('div');
		const dragBounds = mainWindow.document.createElement('div');
		const movementBounds = mainWindow.document.createElement('div');
		mainWindow.document.body.append(parent, dragBounds, movementBounds);
		disposables.add(toDisposable(() => {
			parent.remove();
			dragBounds.remove();
			movementBounds.remove();
		}));
		const service = disposables.add(new ChatPetService(disposables.add(new TestStorageService()), new TestTelemetryService(), new NullLogService(), editorWindowEnvironment));
		disposables.add(new ChatPetWidget(
			createPetHost(parent, dragBounds, movementBounds),
			{ resizeObserverCtor: TestResizeObserver as unknown as typeof ResizeObserver },
			service,
			new TestAccessibilityService(),
			new class extends mock<IContextMenuService>() { }(),
			new class extends mock<ICommandService>() { }(),
			new NullLogService(),
			new class extends mock<IHostService>() {
				override readonly hasFocus = true;
				override readonly onDidChangeFocus = Event.None;
				override readonly onDidChangeActiveWindow = Event.None;
			}(),
			workbenchInstantiationService(undefined, disposables),
		));

		assert.strictEqual(observedTargets.size, 0);
		service.toggle();
		assert.deepStrictEqual(observedTargets, new Set([dragBounds, movementBounds, parent]));
		service.toggle();
		assert.strictEqual(observedTargets.size, 0);
	});

	test('releases a pending pointer monitor before handling arrow-key hops', async () => {
		const parent = mainWindow.document.createElement('div');
		parent.style.cssText = 'position:relative;width:400px;height:240px';
		const input = mainWindow.document.createElement('div');
		input.style.cssText = 'position:absolute;left:0;right:0;bottom:0;height:40px';
		parent.append(input);
		mainWindow.document.body.append(parent);
		disposables.add(toDisposable(() => parent.remove()));
		const service = disposables.add(new ChatPetService(disposables.add(new TestStorageService()), new TestTelemetryService(), new NullLogService(), editorWindowEnvironment));
		service.toggle();
		disposables.add(new ChatPetWidget(
			{
				...createPetHost(parent, input, parent),
				getPlatformTop: () => input.getBoundingClientRect().top,
			},
			undefined,
			service,
			new class extends TestAccessibilityService {
				override isMotionReduced(): boolean { return false; }
			}(),
			new class extends mock<IContextMenuService>() { }(),
			new class extends mock<ICommandService>() { }(),
			new NullLogService(),
			new class extends mock<IHostService>() {
				override readonly hasFocus = true;
				override readonly onDidChangeFocus = Event.None;
				override readonly onDidChangeActiveWindow = Event.None;
			}(),
			workbenchInstantiationService(undefined, disposables),
		));
		const button = parent.querySelector<HTMLElement>('.chat-pet-button');
		assert.ok(button);
		const initialLeft = button.offsetLeft;
		button.dispatchEvent(new mainWindow.PointerEvent('pointerdown', {
			pointerId: 1,
			button: 0,
			buttons: 1,
			bubbles: true,
		}));
		const arrowEvent = new mainWindow.KeyboardEvent('keydown', { code: 'ArrowLeft', key: 'ArrowLeft', bubbles: true, cancelable: true });
		Object.defineProperty(arrowEvent, 'keyCode', { value: 37 });
		button.dispatchEvent(arrowEvent);
		await timeout(650);

		assert.deepStrictEqual({
			initialLeft,
			currentLeft: button.offsetLeft,
		}, {
			initialLeft,
			currentLeft: initialLeft - 24,
		});
	});

	test('always offers Change Color without revealing the slash command', async () => {
		const parent = mainWindow.document.createElement('div');
		mainWindow.document.body.append(parent);
		disposables.add(toDisposable(() => parent.remove()));
		let menu: IContextMenuDelegate | undefined;
		const commands: string[] = [];
		const service = disposables.add(new ChatPetService(disposables.add(new TestStorageService()), new TestTelemetryService(), new NullLogService(), editorWindowEnvironment));
		service.toggle();
		disposables.add(new ChatPetWidget(
			createPetHost(parent, parent, parent),
			undefined,
			service,
			new TestAccessibilityService(),
			new class extends mock<IContextMenuService>() {
				override showContextMenu(delegate: IContextMenuDelegate): void { menu = delegate; }
			}(),
			new class extends mock<ICommandService>() {
				override async executeCommand<T>(id: string): Promise<T | undefined> {
					commands.push(id);
					return undefined;
				}
			}(),
			new NullLogService(),
			new class extends mock<IHostService>() {
				override readonly hasFocus = true;
				override readonly onDidChangeFocus = Event.None;
				override readonly onDidChangeActiveWindow = Event.None;
			}(),
			workbenchInstantiationService(undefined, disposables),
		));
		const button = parent.querySelector<HTMLElement>('.chat-pet-button');
		assert.ok(button);
		button.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
		const locked = menu?.getActions().find(action => action.id === CHAT_PET_CHANGE_COLOR_COMMAND_ID);
		const lockedState = { label: locked?.label, enabled: locked?.enabled };
		assert.ok(locked);
		await locked.run();
		service.unlockAchievement(ChatPetAchievementIds.Blobby);
		button.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
		const actions = menu?.getActions();
		const unlocked = actions?.find(action => action.id === CHAT_PET_CHANGE_COLOR_COMMAND_ID);
		assert.ok(unlocked);
		await unlocked.run();
		assert.deepStrictEqual({
			lockedState,
			unlockedState: { label: unlocked.label, enabled: unlocked.enabled },
			legacyVariants: actions?.filter(action => action.id.startsWith('chat.pet.variant.')).length,
			revealsSlashCommand: actions?.some(action => action.label.includes('/blobby')),
			commands,
		}, {
			lockedState: { label: 'Change Color', enabled: true },
			unlockedState: { label: 'Change Color', enabled: true },
			legacyVariants: 0,
			revealsSlashCommand: false,
			commands: [CHAT_PET_CHANGE_COLOR_COMMAND_ID, CHAT_PET_CHANGE_COLOR_COMMAND_ID],
		});
	});

	test('resets pet size from the context menu', async () => {
		const parent = mainWindow.document.createElement('div');
		const dragBounds = mainWindow.document.createElement('div');
		const movementBounds = mainWindow.document.createElement('div');
		mainWindow.document.body.append(parent, dragBounds, movementBounds);
		disposables.add(toDisposable(() => {
			parent.remove();
			dragBounds.remove();
			movementBounds.remove();
		}));
		let contextMenuDelegate: IContextMenuDelegate | undefined;
		const contextMenuService = new class extends mock<IContextMenuService>() {
			override showContextMenu(delegate: IContextMenuDelegate): void {
				contextMenuDelegate = delegate;
			}
		}();
		const service = disposables.add(new ChatPetService(disposables.add(new TestStorageService()), new TestTelemetryService(), new NullLogService(), editorWindowEnvironment));
		service.toggle();
		service.setScale(4);
		disposables.add(new ChatPetWidget(
			createPetHost(parent, dragBounds, movementBounds),
			undefined,
			service,
			new TestAccessibilityService(),
			contextMenuService,
			new class extends mock<ICommandService>() { }(),
			new NullLogService(),
			new class extends mock<IHostService>() {
				override readonly hasFocus = true;
				override readonly onDidChangeFocus = Event.None;
				override readonly onDidChangeActiveWindow = Event.None;
			}(),
			workbenchInstantiationService(undefined, disposables),
		));
		const button = parent.getElementsByClassName('chat-pet-button')[0] as HTMLElement;

		button.dispatchEvent(new mainWindow.MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
		assert.ok(contextMenuDelegate);
		const resetSizeAction = contextMenuDelegate.getActions().find(action => action.id === 'chat.pet.resetSize');
		assert.ok(resetSizeAction);
		const enabledBeforeReset = resetSizeAction.enabled;
		await resetSizeAction.run();
		button.dispatchEvent(new mainWindow.MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
		assert.ok(contextMenuDelegate);
		const resetSizeActionAtDefault = contextMenuDelegate.getActions().find(action => action.id === 'chat.pet.resetSize');

		assert.deepStrictEqual({
			label: resetSizeAction.label,
			enabledBeforeReset,
			scale: service.scale.get(),
			displaySize: button.style.width,
			enabledAtDefault: resetSizeActionAtDefault?.enabled,
		}, {
			label: 'Reset Size',
			enabledBeforeReset: true,
			scale: 1,
			displaySize: '48px',
			enabledAtDefault: false,
		});
	});

	test('hides the pet from its context menu', async () => {
		const parent = mainWindow.document.createElement('div');
		mainWindow.document.body.append(parent);
		disposables.add(toDisposable(() => parent.remove()));
		let menu: IContextMenuDelegate | undefined;
		const service = disposables.add(new ChatPetService(disposables.add(new TestStorageService()), new TestTelemetryService(), new NullLogService(), editorWindowEnvironment));
		service.toggle();
		disposables.add(new ChatPetWidget(
			createPetHost(parent, parent, parent),
			undefined,
			service,
			new TestAccessibilityService(),
			new class extends mock<IContextMenuService>() {
				override showContextMenu(delegate: IContextMenuDelegate): void { menu = delegate; }
			}(),
			new class extends mock<ICommandService>() { }(),
			new NullLogService(),
			new class extends mock<IHostService>() {
				override readonly hasFocus = true;
				override readonly onDidChangeFocus = Event.None;
				override readonly onDidChangeActiveWindow = Event.None;
			}(),
			workbenchInstantiationService(undefined, disposables),
		));
		const button = parent.querySelector<HTMLElement>('.chat-pet-button');
		assert.ok(button);
		button.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
		const actions = menu?.getActions() ?? [];
		const hide = actions.find(action => action.id === 'chat.pet.hide');
		assert.ok(hide);
		await hide.run();
		await hide.run();

		assert.deepStrictEqual({
			label: hide.label,
			isLast: actions[actions.length - 1] === hide,
			enabled: service.enabled.get(),
		}, {
			label: 'Hide Blobby',
			isLast: true,
			enabled: false,
		});
	});

	test('stacks dragging above sticky scroll and leaves the persistent content fade to the input', () => {
		const session = mainWindow.document.createElement('div');
		session.className = 'interactive-session chat-floating-persistent-content';
		const parent = mainWindow.document.createElement('div');
		parent.className = 'interactive-input-part';
		const persistentContent = mainWindow.document.createElement('div');
		persistentContent.className = 'chat-input-persistent-content chat-persistent-content-visible';
		const input = mainWindow.document.createElement('div');
		input.className = 'chat-input-container';
		const movementBounds = mainWindow.document.createElement('div');
		parent.append(persistentContent, input);
		session.append(parent);
		mainWindow.document.body.append(session, movementBounds);
		disposables.add(toDisposable(() => {
			session.remove();
			movementBounds.remove();
		}));
		const service = disposables.add(new ChatPetService(disposables.add(new TestStorageService()), new TestTelemetryService(), new NullLogService(), editorWindowEnvironment));
		service.toggle();
		disposables.add(new ChatPetWidget(
			createPetHost(parent, input, movementBounds),
			undefined,
			service,
			new class extends TestAccessibilityService {
				override isMotionReduced(): boolean { return false; }
			}(),
			new class extends mock<IContextMenuService>() { }(),
			new class extends mock<ICommandService>() { }(),
			new NullLogService(),
			new class extends mock<IHostService>() {
				override readonly hasFocus = true;
				override readonly onDidChangeFocus = Event.None;
				override readonly onDidChangeActiveWindow = Event.None;
			}(),
			workbenchInstantiationService(undefined, disposables),
		));
		const overlay = parent.getElementsByClassName('chat-pet-overlay')[0];
		const button = parent.getElementsByClassName('chat-pet-button')[0] as HTMLElement;
		const restingZIndex = mainWindow.getComputedStyle(button).zIndex;
		button.classList.add('dragging');
		const draggingZIndex = mainWindow.getComputedStyle(button).zIndex;
		button.classList.remove('dragging');

		assert.deepStrictEqual({
			overlayPrecedesPersistentContent: !!(overlay.compareDocumentPosition(persistentContent) & mainWindow.Node.DOCUMENT_POSITION_FOLLOWING),
			restingZIndex,
			draggingZIndex,
			overlayIsolation: mainWindow.getComputedStyle(overlay).isolation,
			overlayFadeVisible: mainWindow.getComputedStyle(overlay, '::before').content !== 'none',
			persistentFadeVisible: mainWindow.getComputedStyle(persistentContent, '::before').content !== 'none',
		}, {
			overlayPrecedesPersistentContent: true,
			restingZIndex: '1',
			draggingZIndex: '14',
			overlayIsolation: 'auto',
			overlayFadeVisible: false,
			persistentFadeVisible: true,
		});
	});

	test('keeps the resting pet above pinned progress without blocking the other controls', () => {
		const { root, firstParent, button } = createHostTransitionHarness(true);
		root.classList.add('interactive-session');
		firstParent.classList.add('interactive-input-part');
		const persistentContent = mainWindow.document.createElement('div');
		persistentContent.className = 'chat-input-persistent-content chat-persistent-content-visible';
		const progress = mainWindow.document.createElement('div');
		progress.className = 'chat-sticky-progress interactive-item-container chat-persistent-progress';
		progress.textContent = 'Working';
		persistentContent.append(progress);
		const input = mainWindow.document.createElement('button');
		input.style.cssText = 'width:100%;height:100%';
		input.textContent = 'Chat input';
		firstParent.append(persistentContent, input);

		const hitTest = () => {
			const petBounds = button.getBoundingClientRect();
			const progressBounds = progress.getBoundingClientRect();
			const inputBounds = input.getBoundingClientRect();
			const overlapTop = Math.max(petBounds.top, progressBounds.top);
			const overlapBottom = Math.min(petBounds.bottom, progressBounds.bottom);
			const overlapY = (overlapTop + overlapBottom) / 2;
			return {
				progressOverlapsPet: overlapTop < overlapBottom,
				petOnTop: button.contains(mainWindow.document.elementFromPoint(petBounds.left + petBounds.width / 2, overlapY)),
				progressClickable: progress.contains(mainWindow.document.elementFromPoint(progressBounds.left + 4, overlapY)),
				inputClickable: mainWindow.document.elementFromPoint(inputBounds.left + 4, inputBounds.top + inputBounds.height / 2) === input,
			};
		};
		const inFlow = hitTest();
		root.classList.add('chat-floating-persistent-content');
		const floating = hitTest();
		const expected = { progressOverlapsPet: true, petOnTop: true, progressClickable: true, inputClickable: true };
		assert.deepStrictEqual({ inFlow, floating }, { inFlow: expected, floating: { ...expected } });
	});

	test('moves one pet instance between chat hosts without respawning it', () => {
		const firstParent = mainWindow.document.createElement('div');
		const firstBounds = mainWindow.document.createElement('div');
		const secondParent = mainWindow.document.createElement('div');
		const secondBounds = mainWindow.document.createElement('div');
		const movementBounds = mainWindow.document.createElement('div');
		mainWindow.document.body.append(firstParent, firstBounds, secondParent, secondBounds, movementBounds);
		disposables.add(toDisposable(() => {
			firstParent.remove();
			firstBounds.remove();
			secondParent.remove();
			secondBounds.remove();
			movementBounds.remove();
		}));
		const service = disposables.add(new ChatPetService(disposables.add(new TestStorageService()), new TestTelemetryService(), new NullLogService(), editorWindowEnvironment));
		const widget = disposables.add(new ChatPetWidget(
			createPetHost(firstParent, firstBounds, movementBounds),
			undefined,
			service,
			new TestAccessibilityService(),
			new class extends mock<IContextMenuService>() { }(),
			new class extends mock<ICommandService>() { }(),
			new NullLogService(),
			new class extends mock<IHostService>() {
				override readonly hasFocus = true;
				override readonly onDidChangeFocus = Event.None;
				override readonly onDidChangeActiveWindow = Event.None;
			}(),
			workbenchInstantiationService(undefined, disposables),
		));
		const button = firstParent.getElementsByClassName('chat-pet-button')[0];

		widget.setHost(createPetHost(secondParent, secondBounds, movementBounds, true));

		assert.deepStrictEqual({
			firstPetCount: firstParent.getElementsByClassName('chat-pet-button').length,
			secondPetCount: secondParent.getElementsByClassName('chat-pet-button').length,
			sameButton: secondParent.getElementsByClassName('chat-pet-button')[0] === button,
			firstHostClass: firstParent.classList.contains('chat-pet-host'),
			secondHostClass: secondParent.classList.contains('chat-pet-host'),
		}, {
			firstPetCount: 0,
			secondPetCount: 1,
			sameButton: true,
			firstHostClass: false,
			secondHostClass: true,
		});
	});

	test('falls directly from the previous input without hopping and resumes the active request', async () => {
		const { widget, button, overlay, secondHost, secondParent, service } = createHostTransitionHarness();
		const source = button.getBoundingClientRect();
		const spriteDraws = Array.from(button.querySelectorAll<HTMLCanvasElement>('.chat-pet-sprite .chat-pet-canvas'), canvas => {
			const context = canvas.getContext('2d');
			assert.ok(context);
			return sinon.spy(context, 'drawImage');
		});
		widget.setHost(secondHost);
		const departure = {
			left: button.getBoundingClientRect().left,
			top: button.getBoundingClientRect().top,
			relocating: overlay.classList.contains('relocating'),
			tabIndex: button.tabIndex,
		};
		await waitForPetAnimation(() => button.classList.contains('falling'));
		const jumpFrames = spriteDraws.flatMap(draw => draw.getCalls())
			.filter(call => call.args[0] instanceof mainWindow.HTMLImageElement && call.args[0].getAttribute('src')?.includes('buddy-jump-'))
			.map(call => call.args[1] / 96)
			.filter((frame, index, frames) => index === 0 || frame !== frames[index - 1]);
		const fallKeyframes = getPetFallKeyframes(button);
		const duringFall = button.getBoundingClientRect().top;
		button.dispatchEvent(new mainWindow.MouseEvent('click', { bubbles: true }));
		await waitForPetAnimation(() => !overlay.classList.contains('relocating'));
		await waitForPetAnimation(() => button.dataset.state === 'rendering');
		const target = secondParent.getBoundingClientRect();

		assert.deepStrictEqual({
			departure,
			jumpFrames,
			fallKeyframes,
			fallsDown: duringFall >= source.top && duringFall < target.top - source.height,
			landed: button.getBoundingClientRect().bottom === target.top,
			attached: overlay.parentElement === secondParent,
			tabIndex: button.tabIndex,
			savedPosition: service.horizontalPosition.get(),
		}, {
			departure: { left: source.left, top: source.top, relocating: true, tabIndex: -1 },
			jumpFrames: [],
			fallKeyframes: [`${source.top}px`, `${target.top - source.height}px`],
			fallsDown: true,
			landed: true,
			attached: true,
			tabIndex: 0,
			savedPosition: undefined,
		});
	});

	test('preserves the visible departure through a detached host gap and waits for the destination layout', async () => {
		const { root, firstParent, secondParent, secondHost, widget, button, overlay, layout } = createHostTransitionHarness();
		const source = button.getBoundingClientRect();
		button.classList.add('entering');
		layout();
		button.dispatchEvent(new mainWindow.AnimationEvent('animationend', { animationName: 'chat-pet-enter' }));
		await new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => resolve()));
		firstParent.remove();
		const dormant = mainWindow.document.createElement('div');
		widget.setHost(createPetHost(dormant, dormant, dormant));
		secondParent.remove();
		widget.setHost(secondHost);
		const pending = overlay.classList.contains('relocating');
		const pendingPosition = { left: button.getBoundingClientRect().left, top: button.getBoundingClientRect().top };
		root.append(secondParent);
		layout();
		await waitForPetAnimation(() => button.classList.contains('falling'));

		assert.deepStrictEqual({
			pending,
			pendingPosition,
			relocating: overlay.classList.contains('relocating'),
			fallStart: getPetFallKeyframes(button)[0],
		}, {
			pending: true,
			pendingPosition: { left: source.left, top: source.top },
			relocating: true,
			fallStart: `${source.top}px`,
		});
	});

	// Flaky in macOS CI: real-time sprite updates can skip frames under load.
	test.skip('teleports to the top of the movement area and falls onto the new input', async () => {
		const { root, widget, button, overlay, effect, firstHost, firstParent, secondHost, setReducedMotion } = createHostTransitionHarness(true);
		widget.setHost(secondHost);
		await new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => resolve()));
		const source = button.getBoundingClientRect();
		const { top: targetTop } = firstParent.getBoundingClientRect();
		const context = effect.getContext('2d');
		assert.ok(context);
		const drawImage = sinon.spy(context, 'drawImage');
		setReducedMotion(false);
		widget.setHost(firstHost);
		await waitForPetAnimation(() => !effect.classList.contains('hidden'));
		const departure = { left: effect.getBoundingClientRect().left, top: effect.getBoundingClientRect().top, hidden: button.classList.contains('hidden') };
		await waitForPetAnimation(() => effect.getBoundingClientRect().top === root.getBoundingClientRect().top && !effect.classList.contains('hidden'));
		const respawn = { top: effect.getBoundingClientRect().top, aboveInput: effect.getBoundingClientRect().bottom < targetTop };
		await waitForPetAnimation(() => button.classList.contains('falling'));
		const duringFall = {
			state: button.dataset.state,
			effectHidden: effect.classList.contains('hidden'),
			aboveInput: button.getBoundingClientRect().bottom < targetTop,
			tabIndex: button.tabIndex,
		};
		await waitForPetAnimation(() => !overlay.classList.contains('relocating'));
		const frames = drawImage.getCalls().map(call => call.args[1] / 96)
			.filter((frame, index, allFrames) => index === 0 || frame !== allFrames[index - 1]);
		const respawnIndex = frames.indexOf(0);

		assert.deepStrictEqual({
			departure,
			respawn,
			duringFall,
			// Elapsed-time animation can skip intermediate frames when callbacks run late.
			frameEndpoints: [frames[0], frames[respawnIndex], frames.at(-1)],
			framesInOrder: frames.every((frame, index) => index === 0
				|| (index <= respawnIndex ? frame < frames[index - 1] : frame > frames[index - 1])),
			attached: overlay.parentElement === firstParent,
			landed: button.getBoundingClientRect().bottom,
			effectHidden: effect.classList.contains('hidden'),
			buttonHidden: button.classList.contains('hidden'),
			tabIndex: button.tabIndex,
		}, {
			departure: { left: source.left, top: source.top, hidden: true },
			respawn: { top: root.getBoundingClientRect().top, aboveInput: true },
			duringFall: { state: 'falling', effectHidden: true, aboveInput: true, tabIndex: -1 },
			frameEndpoints: [5, 0, 5],
			framesInOrder: true,
			attached: true,
			landed: targetTop,
			effectHidden: true,
			buttonHidden: false,
			tabIndex: 0,
		});
	});

	test('retries a failed respawn image on the next teleport', async () => {
		const { widget, button, overlay, effect, effectImage, firstHost, firstParent, secondHost, setReducedMotion } = createHostTransitionHarness(true);
		widget.setHost(secondHost);
		await new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => resolve()));
		setReducedMotion(false);
		const respawnImageLoaded = whenSpriteLoaded(effectImage);
		widget.setHost(firstHost);
		await respawnImageLoaded;
		await waitForPetAnimation(() => !effect.classList.contains('hidden'));
		const failedWidth = sinon.stub(effectImage, 'naturalWidth').get(() => 0);
		effectImage.dispatchEvent(new mainWindow.Event('error'));
		const afterFailure = {
			source: effectImage.getAttribute('src'),
			relocating: overlay.classList.contains('relocating'),
			effectHidden: effect.classList.contains('hidden'),
			buttonHidden: button.classList.contains('hidden'),
			tabIndex: button.tabIndex,
		};
		failedWidth.restore();
		const sourceWrites = sinon.spy(effectImage, 'src', ['set']);
		setReducedMotion(true);
		widget.setHost(secondHost);
		await new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => resolve()));
		setReducedMotion(false);
		widget.setHost(firstHost);
		await waitForPetAnimation(() => !effect.classList.contains('hidden'));
		await waitForPetAnimation(() => !overlay.classList.contains('relocating'));

		assert.deepStrictEqual({
			afterFailure,
			reloaded: sourceWrites.set.calledOnce,
			attached: overlay.parentElement === firstParent,
			landed: button.getBoundingClientRect().bottom,
		}, {
			afterFailure: { source: null, relocating: false, effectHidden: true, buttonHidden: false, tabIndex: 0 },
			reloaded: true,
			attached: true,
			landed: firstParent.getBoundingClientRect().top,
		});
	});

	test('ignores a late respawn image error after retargeting a teleport into a fall', async () => {
		const { root, widget, button, overlay, effect, effectImage, firstHost, secondHost, secondParent, setReducedMotion } = createHostTransitionHarness(true);
		widget.setHost(secondHost);
		await new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => resolve()));
		setReducedMotion(false);
		widget.setHost(firstHost);
		await waitForPetAnimation(() => !effect.classList.contains('hidden') && effect.getBoundingClientRect().top === root.getBoundingClientRect().top);
		widget.setHost(secondHost);
		await waitForPetAnimation(() => button.classList.contains('falling'));
		effectImage.dispatchEvent(new mainWindow.Event('error'));
		const afterError = {
			relocating: overlay.classList.contains('relocating'),
			falling: button.classList.contains('falling'),
			tabIndex: button.tabIndex,
		};
		await waitForPetAnimation(() => !overlay.classList.contains('relocating'));

		assert.deepStrictEqual({
			afterError,
			attached: overlay.parentElement === secondParent,
			landed: button.getBoundingClientRect().bottom,
		}, {
			afterError: { relocating: true, falling: true, tabIndex: -1 },
			attached: true,
			landed: secondParent.getBoundingClientRect().top,
		});
	});

	test('ignores unpainted intermediate hosts and waits for the final input layout', async () => {
		const { root, widget, button, firstHost, secondHost, secondParent, layout } = createHostTransitionHarness();
		await new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => resolve()));
		const source = button.getBoundingClientRect();
		const provisionalParent = mainWindow.document.createElement('div');
		provisionalParent.style.cssText = 'position:absolute;left:180px;top:80px;width:400px;height:80px';
		root.append(provisionalParent);
		widget.setHost({
			...firstHost,
			parent: provisionalParent,
			dragBounds: provisionalParent,
			getPlatformTop: () => provisionalParent.getBoundingClientRect().top,
		});
		secondParent.style.top = '80px';
		widget.setHost(secondHost);
		const pendingPosition = { left: button.getBoundingClientRect().left, top: button.getBoundingClientRect().top };
		secondParent.style.top = '480px';
		layout();
		await waitForPetAnimation(() => button.classList.contains('falling'));

		assert.deepStrictEqual({
			pendingPosition,
			fallStart: getPetFallKeyframes(button)[0],
		}, {
			pendingPosition: { left: source.left, top: source.top },
			fallStart: `${source.top}px`,
		});
	});

	test('continues a fall through replacement of a disposed provisional host', async () => {
		const { widget, button, overlay, secondHost, secondParent } = createHostTransitionHarness();
		let disposed = false;
		widget.setHost({
			...secondHost,
			getPlatformTop: () => {
				assert.ok(!disposed, 'must not read platform geometry after the host is disposed');
				return secondParent.getBoundingClientRect().top;
			},
		});
		await waitForPetAnimation(() => button.classList.contains('falling'));
		disposed = true;
		const dormant = mainWindow.document.createElement('div');
		widget.setHost(createPetHost(dormant, dormant, dormant));
		widget.setHost(secondHost);
		await waitForPetAnimation(() => overlay.classList.contains('relocating'));
		const continuesFall = overlay.classList.contains('relocating');
		await waitForPetAnimation(() => !overlay.classList.contains('relocating'));

		assert.deepStrictEqual({
			continuesFall,
			attached: overlay.parentElement === secondParent,
			landed: button.getBoundingClientRect().bottom,
		}, {
			continuesFall: true,
			attached: true,
			landed: secondParent.getBoundingClientRect().top,
		});
	});

	test('moves instantly in both directions with reduced motion and between matching host kinds', () => {
		const reduced = createHostTransitionHarness(true);
		reduced.widget.setHost(reduced.secondHost);
		const lower = reduced.button.getBoundingClientRect().bottom;
		reduced.widget.setHost(reduced.firstHost);
		const matching = createHostTransitionHarness(false, 'fall');
		matching.widget.setHost(matching.secondHost);

		assert.deepStrictEqual({
			lower,
			upper: reduced.button.getBoundingClientRect().bottom,
			reducedRelocating: reduced.overlay.classList.contains('relocating'),
			matchingRelocating: matching.overlay.classList.contains('relocating'),
			matchingAttached: matching.overlay.parentElement === matching.secondParent,
		}, {
			lower: reduced.secondParent.getBoundingClientRect().top,
			upper: reduced.firstParent.getBoundingClientRect().top,
			reducedRelocating: false,
			matchingRelocating: false,
			matchingAttached: true,
		});
	});

	test('settles a host transition when reduced motion is enabled or the pet is disabled', async () => {
		const reduced = createHostTransitionHarness();
		reduced.widget.setHost(reduced.secondHost);
		await waitForPetAnimation(() => reduced.button.classList.contains('falling'));
		reduced.setReducedMotion(true);
		const disabled = createHostTransitionHarness();
		disabled.widget.setHost(disabled.secondHost);
		await waitForPetAnimation(() => disabled.button.classList.contains('falling'));
		disabled.service.toggle();

		assert.deepStrictEqual({
			reducedRelocating: reduced.overlay.classList.contains('relocating'),
			reducedBottom: reduced.button.getBoundingClientRect().bottom,
			disabledRelocating: disabled.overlay.classList.contains('relocating'),
			disabledAttached: disabled.overlay.parentElement === disabled.secondParent,
			disabledTabIndex: disabled.button.tabIndex,
		}, {
			reducedRelocating: false,
			reducedBottom: reduced.secondParent.getBoundingClientRect().top,
			disabledRelocating: false,
			disabledAttached: true,
			disabledTabIndex: -1,
		});
	});

	test('retargets a fall when the destination platform moves without completing on transitioncancel', async () => {
		const { widget, button, overlay, secondHost, secondParent, platformChanged } = createHostTransitionHarness();
		widget.setHost(secondHost);
		await waitForPetAnimation(() => button.classList.contains('falling'));
		secondParent.style.top = '560px';
		platformChanged.fire();
		button.dispatchEvent(new mainWindow.TransitionEvent('transitioncancel', { propertyName: 'top' }));
		const retargeting = overlay.classList.contains('relocating');
		await waitForPetAnimation(() => !overlay.classList.contains('relocating'));

		assert.deepStrictEqual({
			retargeting,
			landed: button.getBoundingClientRect().bottom,
			attached: overlay.parentElement === secondParent,
		}, {
			retargeting: true,
			landed: secondParent.getBoundingClientRect().top,
			attached: true,
		});
	});

	test('cancels an interrupted host transition without leaving a floating overlay or pending animation', async () => {
		const { widget, button, overlay, firstHost, firstParent, secondHost } = createHostTransitionHarness();
		widget.setHost(secondHost);
		widget.setHost(firstHost);
		await timeout(700);

		assert.deepStrictEqual({
			relocating: overlay.classList.contains('relocating'),
			attached: overlay.parentElement === firstParent,
			falling: button.classList.contains('falling'),
			tabIndex: button.tabIndex,
			bottom: button.getBoundingClientRect().bottom,
		}, {
			relocating: false,
			attached: true,
			falling: false,
			tabIndex: 0,
			bottom: firstParent.getBoundingClientRect().top,
		});
	});

	test('repeats hops while key requests remain within the hold grace period', () => {
		const clock = sinon.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
		const { controller, events } = createHopHarness();
		disposables.add(toDisposable(() => controller.dispose()));
		controller.request(1, false);
		clock.tick(300);
		controller.request(1, false);
		clock.tick(300);
		controller.onAnimationComplete();
		clock.tick(90);
		clock.tick(300);

		assert.deepStrictEqual(events, [
			'direction:1',
			'request',
			'start',
			'move:24:72',
			'direction:1',
			'request',
			'start',
			'move:24:96',
		]);
	});

	test('uses the latest direction when a hop changes direction before its step', () => {
		const clock = sinon.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
		const { controller, events, getLeft } = createHopHarness();
		disposables.add(toDisposable(() => controller.dispose()));
		controller.request(-1, false);
		clock.tick(100);
		controller.request(1, false);
		clock.tick(200);

		assert.deepStrictEqual({
			events,
			left: getLeft(),
		}, {
			events: [
				'direction:-1',
				'request',
				'start',
				'direction:1',
				'request',
				'move:24:72',
			],
			left: 72,
		});
	});

	test('moves immediately without repetition when motion is reduced', () => {
		const clock = sinon.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
		const { controller, events } = createHopHarness();
		disposables.add(toDisposable(() => controller.dispose()));
		controller.request(-1, true);
		clock.tick(1_000);
		controller.onAnimationComplete();

		assert.deepStrictEqual(events, [
			'direction:-1',
			'request',
			'move:-24:24',
			'reduced',
		]);
	});

	test('clamps repeated hop steps to the movement bounds', () => {
		const clock = sinon.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
		const { controller, events, getLeft } = createHopHarness(0, 0, 24);
		disposables.add(toDisposable(() => controller.dispose()));
		controller.request(-1, false);
		clock.tick(600);
		controller.onAnimationComplete();
		controller.request(1, false);
		clock.tick(600);
		controller.onAnimationComplete();
		controller.request(1, false);
		clock.tick(300);

		assert.deepStrictEqual({
			moves: events.filter(event => event.startsWith('move:')),
			left: getLeft(),
		}, {
			moves: [
				'move:-24:0',
				'move:24:24',
				'move:24:24',
			],
			left: 24,
		});
	});

	test('cancels pending steps and rests when disabled', () => {
		const clock = sinon.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
		const { controller, events } = createHopHarness();
		disposables.add(toDisposable(() => controller.dispose()));
		controller.request(1, false);
		clock.tick(100);
		controller.cancel();
		clock.tick(1_000);

		controller.request(1, false);
		clock.tick(300);
		controller.request(1, false);
		clock.tick(300);
		controller.onAnimationComplete();
		controller.cancel();
		clock.tick(1_000);

		assert.deepStrictEqual(events, [
			'direction:1',
			'request',
			'start',
			'direction:1',
			'request',
			'start',
			'move:24:72',
			'direction:1',
			'request',
		]);
	});

	test('maps chat activity to pet states by priority', () => {
		assert.deepStrictEqual([
			getChatPetBaseState(false, false, false, false, false),
			getChatPetBaseState(false, false, false, false, true),
			getChatPetBaseState(false, false, false, true, false),
			getChatPetBaseState(false, false, false, true, true),
			getChatPetBaseState(true, false, false, true, true),
			getChatPetBaseState(true, true, false, true, true),
			getChatPetBaseState(true, true, true, true, true),
			getChatPetBaseState(true, false, false, true, true, true),
			getChatPetBaseState(true, true, false, true, true, true),
			getChatPetBaseState(true, true, true, true, true, true),
			getChatPetBaseState(false, false, false, false, false, true),
		], [
			'idle',
			'sleep',
			'typing',
			'sleep',
			'rendering',
			'clapping',
			'idle',
			'painting',
			'clapping',
			'idle',
			'idle',
		]);
	});

	/** Creates an active subagent tool invocation for subagent pet tests. */
	function createSubagentTool(id: string, displayName = id): ChatToolInvocation {
		const tool = new ChatToolInvocation(undefined, { id, displayName, modelDescription: 'Subagent', source: ToolDataSource.Internal }, id, undefined, {});
		tool.toolSpecificData = { kind: 'subagent', isActive: true };
		return tool;
	}

	function createSubagentTestModel(parts: IChatProgressResponseContent[], onDidChange: Event<ChatResponseModelChangeReason> = Event.None): IChatModel {
		const response = new class extends mock<IChatResponseModel>() {
			override readonly onDidChange = onDidChange;
			override readonly isPendingConfirmation = constObservable(undefined);
			override readonly response = new class extends mock<IResponse>() { override readonly value = parts; }();
		}();
		const request = new class extends mock<IChatRequestModel>() { override readonly id = 'request'; override readonly response = response; }();
		return new class extends mock<IChatModel>() {
			override readonly onDidChange = Event.None;
			override readonly hasActiveRequest = constObservable(true);
			override readonly lastRequestObs = constObservable(request);
			override getRequests(): IChatRequestModel[] { return [request]; }
		}();
	}

	function setSubagentPetPosition(widget: ChatPetWidget, element: HTMLElement, left: number, top: number): void {
		// eslint-disable-next-line local/code-no-bracket-notation-for-identifiers -- Set up positions without exposing a test-only API.
		const subagentPet = [...widget['_subagentPets'].values()].find(subagentPet => subagentPet.element === element)!;
		// eslint-disable-next-line local/code-no-bracket-notation-for-identifiers -- Set up the private position for layout tests.
		subagentPet['_left'] = left;
		// eslint-disable-next-line local/code-no-bracket-notation-for-identifiers -- Set up the private position for layout tests.
		subagentPet['_top'] = top;
		element.style.left = `${left}px`;
		element.style.top = `${top}px`;
	}

	test('subagent pets update only the changed response while tracking older subagents', () => {
		const { widget, firstHost, overlay } = createHostTransitionHarness(true);
		const changes = [disposables.add(new Emitter<ChatResponseModelChangeReason>()), disposables.add(new Emitter<ChatResponseModelChangeReason>())];
		const tools = ['older', 'current'].map(id => createSubagentTool(id));
		const reads = [0, 0];
		const requests = tools.map((tool, index) => {
			const response = new class extends mock<IChatResponseModel>() {
				override readonly onDidChange = changes[index].event;
				override readonly isPendingConfirmation = constObservable(undefined);
				override readonly response = new class extends mock<IResponse>() {
					override get value(): IChatProgressResponseContent[] { reads[index]++; return [tool]; }
				}();
			}();
			return new class extends mock<IChatRequestModel>() { override readonly id = `request-${index}`; override readonly response = response; }();
		});
		const model = new class extends mock<IChatModel>() {
			override readonly onDidChange = Event.None;
			override readonly hasActiveRequest = constObservable(true);
			override readonly lastRequestObs = constObservable(requests[1]);
			override getRequests(): IChatRequestModel[] { return requests; }
		}();
		widget.setHost({ ...firstHost, model: constObservable(model) });
		assert.strictEqual(overlay.querySelectorAll('.chat-subagent-pet').length, 2);
		// eslint-disable-next-line local/code-no-bracket-notation-for-identifiers -- Verify streamed updates do not reconcile unchanged pets.
		const updateSubagentPets = sinon.spy(widget['_updateSubagentPets']);
		// eslint-disable-next-line local/code-no-bracket-notation-for-identifiers -- Observe reconciliation without exposing a test-only API.
		widget['_updateSubagentPets'] = updateSubagentPets;
		reads[0] = 0;
		changes[1].fire({ reason: 'other' });
		assert.strictEqual(reads[0], 0);
		assert.ok(updateSubagentPets.notCalled);
		tools[0].toolSpecificData = { kind: 'subagent', isActive: false };
		changes[0].fire({ reason: 'other' });
		assert.strictEqual(overlay.querySelectorAll('.chat-subagent-pet').length, 1);
	});

	test('subagent pets react to tool metadata notifications without a response event', () => {
		const { widget, firstHost, overlay } = createHostTransitionHarness(true);
		const tool = createSubagentTool('subagent', 'Subagent');
		widget.setHost({ ...firstHost, model: constObservable(createSubagentTestModel([tool])) });
		assert.strictEqual(overlay.querySelectorAll('.chat-subagent-pet').length, 1);
		tool.toolSpecificData = { kind: 'subagent', isActive: false };
		tool.notifyToolSpecificDataChanged();
		assert.strictEqual(overlay.querySelectorAll('.chat-subagent-pet').length, 0);
	});

	test('subagent pets arrive in sequence and skip subagents that have finished', () => {
		const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		disposables.add(toDisposable(() => clock.restore()));
		const { widget, firstHost, overlay } = createSubagentPetTestHarness({ subagentPetArrivalDelay: 120 }, true);
		const changed = disposables.add(new Emitter<ChatResponseModelChangeReason>());
		const tools = Array.from({ length: 12 }, (_, index) => createSubagentTool(`subagent-${index}`));
		widget.setHost({ ...firstHost, model: constObservable(createSubagentTestModel(tools, changed.event)) });
		assert.strictEqual(overlay.querySelectorAll('.chat-subagent-pet').length, 0);
		tools[1].toolSpecificData = { kind: 'subagent', isActive: false };
		changed.fire({ reason: 'other' });
		clock.tick(119);
		assert.strictEqual(overlay.querySelectorAll('.chat-subagent-pet').length, 0);
		clock.tick(1);
		assert.strictEqual(overlay.querySelectorAll('.chat-subagent-pet').length, 1);
		clock.tick(120);
		assert.strictEqual(overlay.querySelectorAll('.chat-subagent-pet').length, 2);
		// eslint-disable-next-line local/code-no-bracket-notation-for-identifiers -- Check the waiting subagent was skipped.
		assert.ok(!widget['_subagentPets'].has(JSON.stringify(['request', 'subagent-1'])));
		clock.tick(120 * 12);
		assert.strictEqual(overlay.querySelectorAll('.chat-subagent-pet, .chat-subagent-pet-despawning').length, 10);
	});

	test('subagent pets check for a landing only when an arrival is ready', () => {
		const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		disposables.add(toDisposable(() => clock.restore()));
		const { widget, firstHost, firstParent, overlay, layout } = createSubagentPetTestHarness({ subagentPetArrivalDelay: 120 }, true);
		firstParent.style.width = '20px';
		// eslint-disable-next-line local/code-no-bracket-notation-for-identifiers -- Count landing searches without exposing a test-only API.
		const getLanding = sinon.spy(widget, '_getSubagentPetLanding');
		widget.setHost({ ...firstHost, model: constObservable(createSubagentTestModel([createSubagentTool('waiting')])) });
		clock.tick(119);
		assert.strictEqual(getLanding.callCount, 0);
		clock.tick(1);
		assert.strictEqual(getLanding.callCount, 1);
		clock.tick(1000);
		assert.strictEqual(getLanding.callCount, 1);
		assert.strictEqual(overlay.querySelectorAll('.chat-subagent-pet').length, 0);
		firstParent.style.width = '400px';
		layout();
		clock.tick(16 + 120);
		assert.strictEqual(overlay.querySelectorAll('.chat-subagent-pet').length, 1);
	});

	test('waiting subagent pets retry when the main pet moves aside', () => {
		const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		disposables.add(toDisposable(() => clock.restore()));
		const { widget, firstHost, firstParent, button, overlay, service } = createSubagentPetTestHarness({ subagentPetArrivalDelay: 120 }, true);
		service.setScale(2);
		firstParent.style.width = '160px';
		widget.setHost({ ...firstHost, model: constObservable(createSubagentTestModel([createSubagentTool('waiting')])) });
		button.style.left = '32px';
		clock.tick(120);
		assert.strictEqual(overlay.querySelectorAll('.chat-subagent-pet').length, 0);
		// A drag or throw commits its position before settling on the platform.
		button.style.left = '0px';
		// eslint-disable-next-line local/code-no-bracket-notation-for-identifiers -- Exercise the same position update as landing.
		widget['_setHorizontalPosition'](0);
		clock.tick(120);
		assert.strictEqual(overlay.querySelectorAll('.chat-subagent-pet').length, 1);
	});

	test('subagent pet arrivals stop when disabled or the model changes', () => {
		const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		disposables.add(toDisposable(() => clock.restore()));
		const { widget, firstHost, overlay, service } = createSubagentPetTestHarness({ subagentPetArrivalDelay: 120 }, true);
		const tools = ['first', 'second'].map(id => createSubagentTool(id));
		const model = observableValue<IChatModel | undefined>('model', createSubagentTestModel(tools));
		widget.setHost({ ...firstHost, model });
		clock.tick(120);
		assert.strictEqual(overlay.querySelectorAll('.chat-subagent-pet').length, 1);
		model.set(undefined, undefined);
		clock.tick(120);
		assert.strictEqual(overlay.querySelectorAll('.chat-subagent-pet').length, 0);
		model.set(createSubagentTestModel(tools), undefined);
		service.toggle();
		clock.tick(240);
		assert.strictEqual(overlay.querySelectorAll('.chat-subagent-pet, .chat-subagent-pet-despawning').length, 0);
	});

	test('subagent pets fill available slots without replacing active pets', async () => {
		const { widget, firstHost, overlay } = createHostTransitionHarness(true);
		const changed = disposables.add(new Emitter<ChatResponseModelChangeReason>());
		const tools = Array.from({ length: 12 }, (_, index) => createSubagentTool(`subagent-${index}`));
		widget.setHost({ ...firstHost, model: constObservable(createSubagentTestModel(tools, changed.event)) });
		const initial = [...overlay.querySelectorAll<HTMLElement>('.chat-subagent-pet')];
		assert.strictEqual(initial.length, 10);
		tools[10].toolSpecificData = { kind: 'subagent', isActive: false };
		changed.fire({ reason: 'other' });
		assert.deepStrictEqual([...overlay.querySelectorAll('.chat-subagent-pet')], initial);
		tools[0].toolSpecificData = { kind: 'subagent', isActive: false };
		changed.fire({ reason: 'other' });
		assert.strictEqual(overlay.querySelectorAll('.chat-subagent-pet, .chat-subagent-pet-despawning').length, 10);
		await waitForPetAnimation(() => overlay.querySelectorAll('.chat-subagent-pet').length === 10);
		const after = [...overlay.querySelectorAll<HTMLElement>('.chat-subagent-pet')];
		assert.deepStrictEqual(after.slice(0, 9), initial.slice(1));
		assert.ok(!initial.includes(after[9]));
		assert.strictEqual(overlay.querySelectorAll('.chat-subagent-pet-despawning').length, 0);
	});

	for (const completion of ['animation', 'error', 'timer'] as const) {
		test(`subagent pet disappearance releases its slot once when ${completion} completes first`, async () => {
			const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
			disposables.add(toDisposable(() => clock.restore()));
			let visibilityObserver: TestIntersectionObserver | undefined;
			class VisibilityObserver extends TestIntersectionObserver {
				constructor(callback: IntersectionObserverCallback) {
					super(callback);
					visibilityObserver = this;
				}
			}
			const { widget, firstHost, overlay } = createHostTransitionHarness(false, 'teleport', 'stable', VisibilityObserver);
			const changed = disposables.add(new Emitter<ChatResponseModelChangeReason>());
			const tools = Array.from({ length: 12 }, (_, index) => createSubagentTool(`subagent-${index}`));
			widget.setHost({ ...firstHost, model: constObservable(createSubagentTestModel(tools, changed.event)) });
			assert.strictEqual(overlay.querySelectorAll('.chat-subagent-pet').length, 10);
			tools[0].toolSpecificData = { kind: 'subagent', isActive: false };
			changed.fire({ reason: 'other' });
			const disappearing = overlay.querySelector<HTMLElement>('.chat-subagent-pet-despawning')!;
			const image = disappearing.querySelector<HTMLImageElement>('img')!;
			await whenSpriteLoaded(image);
			if (completion === 'animation') {
				const now = mainWindow.performance.now();
				const performanceNow = sinon.stub(mainWindow.performance, 'now').returns(now + 5_000);
				disposables.add(toDisposable(() => performanceNow.restore()));
				visibilityObserver!.setVisible(true, disappearing);
			} else if (completion === 'error') {
				image.dispatchEvent(new mainWindow.Event('error'));
			} else {
				clock.tick(800);
			}
			assert.ok(!disappearing.isConnected);
			// Neither a late image error nor the fallback timer may release another slot.
			image.dispatchEvent(new mainWindow.Event('error'));
			clock.tick(1_000);
			// eslint-disable-next-line local/code-no-bracket-notation-for-identifiers -- Check the slot count after competing completion paths.
			assert.strictEqual(widget['_despawningSubagentPetCount'], 0);
			assert.strictEqual(overlay.querySelectorAll('.chat-subagent-pet, .chat-subagent-pet-despawning').length, 10);
		});
	}

	test('subagent pets preserve waiting order when an earlier response changes', async () => {
		const { widget, firstHost, overlay } = createHostTransitionHarness(true);
		const changed = disposables.add(new Emitter<ChatResponseModelChangeReason>());
		const modelChanged = disposables.add(new Emitter<IChatChangeEvent>());
		const olderTools = Array.from({ length: 11 }, (_, index) => createSubagentTool(`older-${index}`));
		const newerTools = [createSubagentTool('newer')];
		let reads = 0;
		const requests = [olderTools, newerTools].map((parts, index) => {
			const response = new class extends mock<IChatResponseModel>() {
				override readonly onDidChange = index === 0 ? changed.event : Event.None;
				override readonly isPendingConfirmation = constObservable(undefined);
				override readonly response = new class extends mock<IResponse>() { override get value(): IChatProgressResponseContent[] { reads++; return parts; } }();
			}();
			return new class extends mock<IChatRequestModel>() { override readonly id = `request-${index}`; override readonly response = response; }();
		});
		const model = new class extends mock<IChatModel>() {
			override readonly onDidChange = modelChanged.event;
			override readonly hasActiveRequest = constObservable(true);
			override readonly lastRequestObs = constObservable(requests[1]);
			override getRequests(): IChatRequestModel[] { return requests; }
		}();
		widget.setHost({ ...firstHost, model: constObservable(model) });
		olderTools.push(createSubagentTool('later'));
		changed.fire({ reason: 'other' });
		reads = 0;
		modelChanged.fire({ kind: 'setCustomTitle', title: 'New title' });
		modelChanged.fire({ kind: 'setSessionCost' });
		assert.strictEqual(reads, 0);
		modelChanged.fire({ kind: 'addRequest', request: requests[1] });
		// eslint-disable-next-line local/code-no-bracket-notation-for-identifiers -- Verify waiting order survives a request-list rebuild.
		assert.deepStrictEqual([...widget['_activeSubagentIds']].slice(-2), [JSON.stringify(['request-1', 'newer']), JSON.stringify(['request-0', 'later'])]);
		olderTools[0].toolSpecificData = { kind: 'subagent', isActive: false };
		changed.fire({ reason: 'other' });
		await waitForPetAnimation(() => overlay.querySelectorAll('.chat-subagent-pet').length === 10);
		// eslint-disable-next-line local/code-no-bracket-notation-for-identifiers -- Verify which waiting subagent received the slot.
		const pets = widget['_subagentPets'];
		assert.deepStrictEqual({ older: pets.has(JSON.stringify(['request-0', 'older-10'])), newer: pets.has(JSON.stringify(['request-1', 'newer'])) }, { older: true, newer: false });
	});

	test('shows one subagent pet per active subagent and removes it when it stops', async () => {
		const { widget, firstHost, button, overlay, service } = createHostTransitionHarness();
		const responseChanged = disposables.add(new Emitter<ChatResponseModelChangeReason>());
		const parts: IChatProgressResponseContent[] = [];
		const modelValue = observableValue<IChatModel | undefined>('model', createSubagentTestModel(parts, responseChanged.event));
		widget.setHost({ ...firstHost, model: modelValue });
		service.unlockAchievement(getChatPetAchievementForAccessory(ChatPetAccessoryIds.CowboyHat).id);
		service.setAccessory(ChatPetAccessoryIds.CowboyHat);
		const createSubagent = (id: string) => {
			const tool = createSubagentTool(id);
			parts.push(tool);
			responseChanged.fire({ reason: 'other' });
			return tool;
		};
		button.style.left = '0px';
		button.style.top = '-100px';
		const mainPupils = button.querySelectorAll<HTMLElement>('.chat-pet-pupil');
		for (const pupil of mainPupils) {
			pupil.style.transform = 'translate(2px, -2px)';
		}
		const first = createSubagent('first');
		const firstSubagentPet = overlay.querySelector<HTMLElement>('.chat-subagent-pet')!;
		assert.deepStrictEqual([...firstSubagentPet.querySelectorAll<HTMLElement>('.chat-pet-pupil')].map(pupil => pupil.style.transform), ['', '']);
		assert.deepStrictEqual([...mainPupils].map(pupil => pupil.style.transform), ['translate(2px, -2px)', 'translate(2px, -2px)']);
		assert.ok(firstSubagentPet.offsetLeft >= button.offsetLeft + button.offsetWidth);
		const subagentPetSize = 48 * 0.5;
		assert.strictEqual(Number.parseFloat(firstSubagentPet.style.top) + subagentPetSize, 0);
		const [bodyImage, accessoryImage] = firstSubagentPet.querySelectorAll<HTMLImageElement>('img');
		assert.ok(accessoryImage?.src.includes('/accessories/'));
		await Promise.all([bodyImage.decode(), accessoryImage.decode()]);
		const subagentPetCanvas = firstSubagentPet.querySelector<HTMLCanvasElement>('canvas')!;
		const draws = sinon.spy(subagentPetCanvas.getContext('2d')!, 'drawImage');
		bodyImage.dispatchEvent(new mainWindow.Event('load'));
		assert.ok(draws.calledWith(accessoryImage));
		assert.strictEqual(draws.getCalls().filter(call => call.args[0] !== accessoryImage).length, 1);
		draws.restore();
		button.dataset.state = 'idle';
		const subagentPetPupil = firstSubagentPet.querySelector<HTMLElement>('.chat-pet-pupil')!;
		const mainPupil = button.querySelector<HTMLElement>('.chat-pet-pupil')!;
		assert.strictEqual(mainWindow.getComputedStyle(subagentPetPupil).height, mainWindow.getComputedStyle(mainPupil).height);
		assert.strictEqual(mainWindow.getComputedStyle(subagentPetPupil).height, '8px');
		widget.setHost({ ...firstHost, transition: undefined, model: modelValue, getPlatforms: () => {
			const bounds = overlay.getBoundingClientRect();
			return [
				{ left: bounds.left, right: bounds.right, top: bounds.top - 60 },
				{ left: bounds.left, right: bounds.right, top: bounds.top, isDefault: true },
			];
		} });
		button.style.left = '300px';
		button.style.top = '-140px';
		createSubagent('second');
		const subagentPets = overlay.querySelectorAll<HTMLElement>('.chat-subagent-pet');
		assert.ok(subagentPets[1].offsetLeft + subagentPetSize <= button.offsetLeft || subagentPets[1].offsetLeft >= button.offsetLeft + button.offsetWidth);
		assert.strictEqual(Number.parseFloat(subagentPets[1].style.top) + subagentPetSize, -60);
		assert.strictEqual(overlay.querySelectorAll('.chat-subagent-pet').length, 2);
		assert.strictEqual([...overlay.querySelectorAll<HTMLElement>('.chat-subagent-pet')].filter(subagentPet => subagentPet.getAnimations().length > 0).length, 2);
		assert.strictEqual(button.querySelectorAll('.chat-subagent-pet').length, 0);
		assert.ok(overlay.querySelector('.chat-subagent-pet img')?.getAttribute('src')?.includes('buddy-'));
		const subagentPet = overlay.querySelector<HTMLElement>('.chat-subagent-pet')!;
		const position = subagentPet.style.left;
		button.style.left = '300px';
		button.style.transform = 'rotate(45deg)';
		assert.strictEqual(subagentPet.style.left, position);
		first.toolSpecificData = { kind: 'subagent', isActive: false };
		responseChanged.fire({ reason: 'other' });
		assert.strictEqual(overlay.querySelectorAll('.chat-subagent-pet').length, 1);
		assert.ok(firstSubagentPet.classList.contains('chat-subagent-pet-despawning'));
		assert.strictEqual(overlay.querySelector('.chat-subagent-pet'), subagentPets[1]);
		const third = createSubagent('third');
		const thirdSubagentPet = overlay.querySelectorAll<HTMLElement>('.chat-subagent-pet')[1];
		parts.splice(parts.indexOf(third), 1);
		const replacement = createSubagentTool('replacement', 'Replacement');
		parts.push(replacement);
		responseChanged.fire({ reason: 'other' });
		assert.ok(thirdSubagentPet.classList.contains('chat-subagent-pet-despawning'));
		assert.strictEqual(overlay.querySelector('.chat-subagent-pet'), subagentPets[1]);
		assert.strictEqual(overlay.querySelectorAll('.chat-subagent-pet').length, 2);
		assert.ok(overlay.querySelector('.chat-subagent-pet-despawning img')?.getAttribute('src')?.includes('buddy-respawn-'));
		modelValue.set(undefined, undefined);
		assert.strictEqual(overlay.querySelectorAll('.chat-subagent-pet').length, 0);
		await waitForPetAnimation(() => !overlay.querySelector('.chat-subagent-pet-despawning'));
		assert.strictEqual(overlay.querySelectorAll('.chat-subagent-pet-despawning').length, 0);
	});

	test('subagent pets use restored geometry when the initial model already has a subagent', () => {
		const tool = createSubagentTool('subagent', 'Subagent');
		const model = createSubagentTestModel([tool]);
		const { button, overlay } = createHostTransitionHarness(true, 'teleport', undefined, undefined, undefined, false, service => {
			service.setScale(2);
			service.setHorizontalPosition(0.8);
		}, { initialModel: model });
		const subagentPet = overlay.querySelector<HTMLElement>('.chat-subagent-pet')!;
		assert.strictEqual(Number.parseFloat(subagentPet.style.transform.slice(6)), 1);
		assert.ok(subagentPet.offsetLeft + 48 <= button.offsetLeft || subagentPet.offsetLeft >= button.offsetLeft + button.offsetWidth);
	});

	test('subagent pets stop when disabled and return for active subagents when re-enabled', async () => {
		const { widget, firstHost, overlay, service } = createHostTransitionHarness();
		const changed = disposables.add(new Emitter<ChatResponseModelChangeReason>());
		const parts: IChatProgressResponseContent[] = [];
		widget.setHost({ ...firstHost, model: constObservable(createSubagentTestModel(parts, changed.event)) });
		const tool = createSubagentTool('first', 'First');
		parts.push(tool);
		changed.fire({ reason: 'other' });
		const first = overlay.querySelector<HTMLElement>('.chat-subagent-pet')!;
		await whenSpriteLoaded(first.querySelector<HTMLImageElement>('img')!);
		service.toggle();
		assert.strictEqual(first.isConnected, false);
		const second = createSubagentTool('second', 'Second');
		parts.push(second);
		changed.fire({ reason: 'other' });
		assert.strictEqual(overlay.querySelectorAll('.chat-subagent-pet').length, 0);
		service.toggle();
		assert.strictEqual(overlay.querySelectorAll('.chat-subagent-pet').length, 2);
	});

	test('subagent pets avoid existing positions when the main pet moves between subagents', () => {
		const { widget, firstHost, button, overlay } = createHostTransitionHarness(true);
		const changed = disposables.add(new Emitter<ChatResponseModelChangeReason>());
		const parts: IChatProgressResponseContent[] = [];
		widget.setHost({ ...firstHost, model: constObservable(createSubagentTestModel(parts, changed.event)) });
		const add = (id: string) => {
			const tool = createSubagentTool(id);
			parts.push(tool);
			changed.fire({ reason: 'other' });
		};
		button.style.left = '300px';
		add('first');
		button.style.left = '324px';
		add('second');
		const [first, second] = overlay.querySelectorAll<HTMLElement>('.chat-subagent-pet');
		assert.ok(second.offsetLeft + 24 <= first.offsetLeft || first.offsetLeft + 24 <= second.offsetLeft
			|| Number.parseFloat(second.style.top) + 24 <= Number.parseFloat(first.style.top) || Number.parseFloat(first.style.top) + 24 <= Number.parseFloat(second.style.top));
	});

	test('subagent pets spawn across the platform and stack where their paths overlap', async () => {
		let randomValue = 0;
		const { widget, firstHost, button, overlay, firstParent, layout } = createSubagentPetTestHarness({ random: () => randomValue }, true);
		const changed = disposables.add(new Emitter<ChatResponseModelChangeReason>());
		const parts: IChatProgressResponseContent[] = [];
		widget.setHost({ ...firstHost, model: constObservable(createSubagentTestModel(parts, changed.event)) });
		button.style.left = '300px';
		const add = (id: string, position: number) => {
			randomValue = position;
			const tool = createSubagentTool(id);
			parts.push(tool);
			changed.fire({ reason: 'other' });
		};
		add('left', 0.1);
		add('right', 0.9);
		add('above', 0.1);
		const [left, right, above] = [...overlay.querySelectorAll<HTMLElement>('.chat-subagent-pet')];
		assert.ok(right.offsetLeft - left.offsetLeft > 200);
		assert.strictEqual(above.style.left, left.style.left);
		assert.strictEqual(Number.parseFloat(above.style.top) + 24, Number.parseFloat(left.style.top));
		firstParent.style.width = '120px';
		layout();
		const bounds = firstParent.getBoundingClientRect();
		await waitForPetAnimation(() => [left, right, above].every(subagentPet => {
			const rect = subagentPet.getBoundingClientRect();
			return rect.left >= bounds.left - 0.1 && rect.right <= bounds.right + 0.1 && rect.bottom <= bounds.top + 0.1 && subagentPet.querySelector('img')?.getAttribute('src')?.includes('buddy-idle-');
		}));
		const rects = [left, right, above].map(subagentPet => subagentPet.getBoundingClientRect());
		assert.ok(rects.every(rect => rect.left >= bounds.left - 0.1 && rect.right <= bounds.right + 0.1 && rect.bottom <= bounds.top + 0.1));
		assert.ok(rects.every((rect, index) => rects.slice(index + 1).every(other =>
			rect.right <= other.left + 0.1 || other.right <= rect.left + 0.1 || rect.bottom <= other.top + 0.1 || other.bottom <= rect.top + 0.1)));
	});

	test('stacked subagent pets settle into valid positions when their size changes', async () => {
		const { widget, firstHost, firstParent, root, overlay, service } = createHostTransitionHarness(true);
		const tools = ['bottom', 'middle', 'top'].map(id => createSubagentTool(id));
		widget.setHost({ ...firstHost, model: constObservable(createSubagentTestModel(tools)) });
		const pets = [...overlay.querySelectorAll<HTMLElement>('.chat-subagent-pet')];
		pets.forEach((pet, index) => setSubagentPetPosition(widget, pet, 48, -(index + 1) * 24));
		for (const scale of [2, 1]) {
			service.setScale(scale);
			await waitForPetAnimation(() => pets.every(pet => pet.isConnected && pet.getAnimations().length === 0 && pet.querySelector('img')?.getAttribute('src')?.includes('buddy-idle-') === true));
			const rects = pets.map(pet => pet.getBoundingClientRect());
			const input = firstParent.getBoundingClientRect();
			const movement = root.getBoundingClientRect();
			assert.ok(rects.every(rect => Math.abs(rect.width - 24 * scale) < 0.1 && Math.abs(rect.height - 24 * scale) < 0.1
				&& rect.left >= input.left - 0.1 && rect.right <= input.right + 0.1 && rect.top >= movement.top - 0.1 && rect.bottom <= input.top + 0.1));
			assert.ok(rects.every((rect, index) => rects.slice(index + 1).every(other =>
				rect.right <= other.left + 0.1 || other.right <= rect.left + 0.1 || rect.bottom <= other.top + 0.1 || other.bottom <= rect.top + 0.1)));
			assert.ok(rects.every(rect => Math.abs(rect.bottom - input.top) < 0.1 || rects.some(other => other !== rect
				&& rect.left < other.right && rect.right > other.left && Math.abs(rect.bottom - other.top) < 0.1)));
		}
	});

	test('subagent pets retarget an active arrival fall when scaled', () => {
		const { widget, firstHost, overlay, service } = createHostTransitionHarness(false);
		widget.setHost({ ...firstHost, model: constObservable(createSubagentTestModel([createSubagentTool('first')])) });
		const pet = overlay.querySelector<HTMLElement>('.chat-subagent-pet')!;
		const fall = pet.getAnimations().find(animation => (animation.effect as KeyframeEffect).getKeyframes().some(frame => frame.top !== undefined));
		assert.ok(fall);
		service.setScale(2);
		const retargetedFall = pet.getAnimations().find(animation => (animation.effect as KeyframeEffect).getKeyframes().some(frame => frame.top !== undefined));
		assert.ok(retargetedFall);
		assert.notStrictEqual(retargetedFall, fall);
		const keyframes = (retargetedFall.effect as KeyframeEffect).getKeyframes();
		assert.strictEqual(keyframes[keyframes.length - 1].top, pet.style.top);
	});

	test('subagent pets continue relocation after scaling during a fall', async () => {
		const { widget, firstHost, firstParent, overlay, service, layout } = createHostTransitionHarness(false);
		widget.setHost({ ...firstHost, model: constObservable(createSubagentTestModel([createSubagentTool('first')])) });
		const pet = overlay.querySelector<HTMLElement>('.chat-subagent-pet')!;
		pet.getAnimations().forEach(animation => animation.cancel());
		setSubagentPetPosition(widget, pet, 220, -24);
		firstParent.style.width = '120px';
		layout();
		await waitForPetAnimation(() => pet.getAnimations().some(animation => (animation.effect as KeyframeEffect).getKeyframes().some(frame => frame.top !== undefined)));
		service.setScale(2);
		const fall = pet.getAnimations().find(animation => (animation.effect as KeyframeEffect).getKeyframes().some(frame => frame.top !== undefined));
		assert.ok(fall);
		const keyframes = (fall.effect as KeyframeEffect).getKeyframes();
		assert.strictEqual(keyframes[keyframes.length - 1].top, pet.style.top);
		fall.finish();
		await waitForPetAnimation(() => pet.querySelector('img')?.getAttribute('src')?.includes('buddy-respawn-') === true);
	});

	for (const reducedMotion of [false, true]) {
		for (const enlarge of [true, false]) {
			test(`subagent pets relocate only invalid placements when ${enlarge ? 'enlarged' : 'shrunk'} (${reducedMotion ? 'reduced motion' : 'animated'})`, async () => {
				const { widget, firstHost, overlay, service } = createHostTransitionHarness(reducedMotion);
				service.setScale(enlarge ? 1 : 2);
				const tools = ['first', 'second', 'unaffected'].map(id => createSubagentTool(id));
				widget.setHost({ ...firstHost, model: constObservable(createSubagentTestModel(tools)) });
				const pets = [...overlay.querySelectorAll<HTMLElement>('.chat-subagent-pet')];
				const positions = enlarge ? [[120, -24], [150, -24], [280, -24]] : [[48, -48], [80, -96], [280, -48]];
				pets.forEach((pet, index) => {
					pet.getAnimations().forEach(animation => animation.cancel());
					setSubagentPetPosition(widget, pet, positions[index][0], positions[index][1]);
				});
				service.setScale(enlarge ? 2 : 1);
				assert.deepStrictEqual(pets.map(pet => Number.parseFloat(pet.style.top) > 0), enlarge ? [true, false, false] : [false, true, false]);
				await waitForPetAnimation(() => pets.every(pet => pet.getAnimations().length === 0 && pet.querySelector('img')?.getAttribute('src')?.includes('buddy-idle-') === true));
				const rects = pets.map(pet => pet.getBoundingClientRect());
				assert.ok(rects.every((rect, index) => rects.slice(index + 1).every(other =>
					rect.right <= other.left + 0.1 || other.right <= rect.left + 0.1 || rect.bottom <= other.top + 0.1 || other.bottom <= rect.top + 0.1)));
			});
		}

		for (const dimension of ['height', 'width'] as const) {
			test(`subagent pets wait for enough ${dimension} and return after resizing (${reducedMotion ? 'reduced motion' : 'animated'})`, async () => {
				const { widget, firstHost, overlay, firstParent, service, layout } = createHostTransitionHarness(reducedMotion);
				service.setScale(2);
				const changed = disposables.add(new Emitter<ChatResponseModelChangeReason>());
				const tools = [createSubagentTool('first')];
				widget.setHost({ ...firstHost, model: constObservable(createSubagentTestModel(tools, changed.event)) });
				const originalPet = overlay.querySelector<HTMLElement>('.chat-subagent-pet')!;
				assert.strictEqual(originalPet.getBoundingClientRect().height, 48);
				if (dimension === 'height') {
					firstParent.style.top = '40px';
				} else {
					firstParent.style.width = '40px';
				}
				layout();
				await waitForPetAnimation(() => originalPet.querySelector('img')?.getAttribute('src')?.includes('buddy-respawn-') === true);
				assert.ok(originalPet.isConnected);
				await waitForPetAnimation(() => !originalPet.isConnected);
				tools.push(createSubagentTool('second'));
				changed.fire({ reason: 'other' });
				assert.deepStrictEqual({
					pets: overlay.querySelectorAll('.chat-subagent-pet').length,
					oldPetConnected: originalPet.isConnected,
					oldPetAnimations: originalPet.getAnimations().length,
				}, { pets: 0, oldPetConnected: false, oldPetAnimations: 0 });
				firstParent.style.top = '180px';
				firstParent.style.width = '400px';
				layout();
				await waitForPetAnimation(() => overlay.querySelectorAll('.chat-subagent-pet').length === 2);
				const restoredPets = [...overlay.querySelectorAll<HTMLElement>('.chat-subagent-pet')];
				await waitForPetAnimation(() => restoredPets.every(pet => pet.getAnimations().length === 0 && pet.querySelector('img')?.getAttribute('src')?.includes('buddy-idle-') === true));
				assert.deepStrictEqual({
					pets: restoredPets.length,
					sizes: restoredPets.map(pet => pet.getBoundingClientRect().height),
					aboveInput: restoredPets.every(pet => pet.getBoundingClientRect().bottom <= firstParent.getBoundingClientRect().top + 0.01),
				}, { pets: 2, sizes: [48, 48], aboveInput: true });
			});
		}

		test(`subagent pets keep their size and only displaced pets respawn (${reducedMotion ? 'reduced motion' : 'animated'})`, async () => {
			const { widget, firstHost, overlay, firstParent, layout } = createHostTransitionHarness(reducedMotion);
			const tools = ['stays', 'upper', 'support', 'outside'].map(id => createSubagentTool(id));
			widget.setHost({ ...firstHost, model: constObservable(createSubagentTestModel(tools)) });
			const subagentPets = [...overlay.querySelectorAll<HTMLElement>('.chat-subagent-pet')];
			const scales = subagentPets.map(subagentPet => subagentPet.style.transform);
			for (const [index, subagentPet] of subagentPets.entries()) {
				subagentPet.getAnimations().forEach(animation => animation.cancel());
				setSubagentPetPosition(widget, subagentPet, [20, 80, 90, 220][index], index === 1 ? -48 : -24);
			}
			firstParent.style.width = '120px';
			layout();
			layout();
			layout();
			assert.deepStrictEqual(subagentPets.map(subagentPet => subagentPet.style.left), ['20px', '80px', '90px', '220px']);
			await waitForPetAnimation(() => subagentPets[2].querySelector('img')?.getAttribute('src')?.includes('buddy-respawn-') === true
				&& subagentPets[3].querySelector('img')?.getAttribute('src')?.includes('buddy-respawn-') === true);
			assert.deepStrictEqual({
				stays: [subagentPets[0].style.left, subagentPets[0].style.top],
				upper: [subagentPets[1].style.left, subagentPets[1].style.top],
			}, { stays: ['20px', '-24px'], upper: ['80px', '-24px'] });
			await waitForPetAnimation(() => subagentPets.every(subagentPet => subagentPet.getAnimations().length === 0 && subagentPet.querySelector('img')?.getAttribute('src')?.includes('buddy-idle-') === true));
			assert.deepStrictEqual(subagentPets.map(subagentPet => subagentPet.style.transform), scales);
			const input = firstParent.getBoundingClientRect();
			const rects = subagentPets.map(subagentPet => subagentPet.getBoundingClientRect());
			assert.ok(rects.every(rect => rect.left >= input.left - 0.1 && rect.right <= input.right + 0.1 && rect.bottom <= input.top + 0.1));
			assert.ok(rects.every((rect, index) => rects.slice(index + 1).every(other =>
				rect.right <= other.left + 0.1 || other.right <= rect.left + 0.1 || rect.bottom <= other.top + 0.1 || other.bottom <= rect.top + 0.1)));
		});
	}

	test('subagent pets start falling near the edge while resizing continues', () => {
		const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		disposables.add(toDisposable(() => clock.restore()));
		const { widget, firstHost, firstParent, overlay, layout } = createHostTransitionHarness(true);
		const tool = createSubagentTool('edge', 'Edge');
		widget.setHost({ ...firstHost, model: constObservable(createSubagentTestModel([tool])) });
		const subagentPet = overlay.querySelector<HTMLElement>('.chat-subagent-pet')!;
		setSubagentPetPosition(widget, subagentPet, 98, -24);
		firstParent.style.width = '120px';
		layout();
		clock.tick(8);
		layout();
		assert.ok(subagentPet.querySelector('img')?.getAttribute('src')?.includes('buddy-idle-'));
		clock.tick(8);
		assert.ok(subagentPet.querySelector('img')?.getAttribute('src')?.includes('buddy-respawn-'));
	});

	test('subagent pets spawn inside the visible window when their platform extends beyond it', () => {
		const { widget, firstHost, root, firstParent, button, overlay } = createSubagentPetTestHarness({ random: () => 0.99 }, true);
		root.style.width = `${mainWindow.innerWidth + 240}px`;
		firstParent.style.left = `${mainWindow.innerWidth - 120}px`;
		firstParent.style.width = '240px';
		const changed = disposables.add(new Emitter<ChatResponseModelChangeReason>());
		const tools: ChatToolInvocation[] = [];
		widget.setHost({ ...firstHost, model: constObservable(createSubagentTestModel(tools, changed.event)) });
		button.style.left = '0px';
		const tool = createSubagentTool('edge', 'Edge');
		tools.push(tool);
		changed.fire({ reason: 'other' });
		const rect = overlay.querySelector<HTMLElement>('.chat-subagent-pet')!.getBoundingClientRect();
		assert.ok(rect.right <= mainWindow.innerWidth - 12 + 0.1);
	});

	for (const petLeft of [0, 192]) {
		for (const staggered of [false, true]) {
			test(`subagent pets land above the input without a resize (main pet at ${petLeft}, ${staggered ? 'staggered' : 'together'})`, () => {
				const { widget, firstHost, button, overlay, firstParent } = createHostTransitionHarness(true);
				firstParent.style.width = '240px';
				button.style.left = `${petLeft}px`;
				const changed = disposables.add(new Emitter<ChatResponseModelChangeReason>());
				const tools: ChatToolInvocation[] = [];
				widget.setHost({ ...firstHost, transition: undefined, model: constObservable(createSubagentTestModel(tools, changed.event)) });
				const checkLanding = (count: number) => {
					const input = firstParent.getBoundingClientRect();
					const subagentPets = [...overlay.querySelectorAll<HTMLElement>('.chat-subagent-pet')].map(subagentPet => subagentPet.getBoundingClientRect());
					assert.deepStrictEqual({
						count: subagentPets.length,
						aboveInput: subagentPets.every(subagentPet => subagentPet.bottom <= input.top + 0.1),
						withinWidth: subagentPets.every(subagentPet => subagentPet.left >= input.left - 0.1 && subagentPet.right <= input.right + 0.1),
					}, { count, aboveInput: true, withinWidth: true });
				};
				for (let index = 0; index < 10; index++) {
					const id = `subagent-${index}`;
					const tool = createSubagentTool(id);
					tools.push(tool);
					if (staggered) {
						changed.fire({ reason: 'other' });
						checkLanding(index + 1);
					}
				}
				changed.fire({ reason: 'other' });
				checkLanding(10);
				tools[0].toolSpecificData = { kind: 'subagent', isActive: false };
				changed.fire({ reason: 'other' });
				checkLanding(9);
			});
		}
	}

	test('subagent pets keep their initial size when crowded and resized', () => {
		const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		disposables.add(toDisposable(() => clock.restore()));
		const { widget, firstHost, overlay, firstParent, root, layout } = createHostTransitionHarness(true);
		const tools = Array.from({ length: 100 }, (_, index) => createSubagentTool(`subagent-${index}`));
		widget.setHost({ ...firstHost, transition: undefined, model: constObservable(createSubagentTestModel(tools)) });
		const subagentPets = [...overlay.querySelectorAll<HTMLElement>('.chat-subagent-pet')];
		const initialSize = subagentPets[0].getBoundingClientRect().width;
		assert.ok(Math.abs(initialSize - 24) < 0.1);
		assert.ok(subagentPets.every(subagentPet => Math.abs(subagentPet.getBoundingClientRect().width - initialSize) < 0.1));
		for (const width of [120, 80, 120]) {
			firstParent.style.width = `${width}px`;
			root.style.height = '64px';
			firstParent.style.top = '32px';
			layout();
			clock.tick(16);
			assert.ok([...overlay.querySelectorAll<HTMLElement>('.chat-subagent-pet')].every(subagentPet => Math.abs(subagentPet.getBoundingClientRect().width - initialSize) < 0.1));
		}
	});

	for (const petLeft of [0, 300]) {
		test(`subagent pets stay in a bounded area with many subagents (main pet at ${petLeft})`, async () => {
			const { widget, firstHost, button, overlay, firstParent, root, layout } = createHostTransitionHarness(true);
			const changed = disposables.add(new Emitter<ChatResponseModelChangeReason>());
			const tools = Array.from({ length: 100 }, (_, index) => createSubagentTool(`subagent-${index}`));
			button.style.left = `${petLeft}px`;
			widget.setHost({ ...firstHost, transition: undefined, model: constObservable(createSubagentTestModel(tools, changed.event)) });
			const checkBounds = (count: number) => {
				const rects = [...overlay.querySelectorAll<HTMLElement>('.chat-subagent-pet')].map(subagentPet => subagentPet.getBoundingClientRect());
				const input = firstParent.getBoundingClientRect();
				const movement = root.getBoundingClientRect();
				const left = Math.min(...rects.map(rect => rect.left));
				const right = Math.max(...rects.map(rect => rect.right));
				const top = Math.min(...rects.map(rect => rect.top));
				const bottom = Math.max(...rects.map(rect => rect.bottom));
				assert.deepStrictEqual({
					count: rects.length,
					withinChat: left >= input.left - 0.1 && right <= input.right + 0.1 && top >= movement.top - 0.1 && bottom <= Math.min(input.top, movement.bottom) + 0.1,
					bounded: right - left <= input.width + 0.1 && bottom - top <= 500.1,
					largeEnough: rects.every(rect => rect.width >= 9.5 && rect.height >= 9.5),
					noOverlap: rects.every((rect, index) => rects.slice(index + 1).every(other =>
						rect.right <= other.left + 0.1 || other.right <= rect.left + 0.1 || rect.bottom <= other.top + 0.1 || other.bottom <= rect.top + 0.1)),
				}, { count, withinChat: true, bounded: true, largeEnough: true, noOverlap: true }, JSON.stringify({ left, right, top, bottom, input: input.toJSON(), movement: movement.toJSON() }));
			};
			checkBounds(10);
			firstParent.style.width = '120px';
			layout();
			await waitForPetAnimation(() => [...overlay.querySelectorAll<HTMLElement>('.chat-subagent-pet')].every(subagentPet => {
				const rect = subagentPet.getBoundingClientRect();
				const input = firstParent.getBoundingClientRect();
				return rect.left >= input.left - 0.1 && rect.right <= input.right + 0.1 && rect.bottom <= input.top + 0.1 && subagentPet.querySelector('img')?.getAttribute('src')?.includes('buddy-idle-');
			}));
			checkBounds(overlay.querySelectorAll('.chat-subagent-pet').length);
			root.style.height = '64px';
			firstParent.style.top = '32px';
			layout();
			await waitForPetAnimation(() => [...overlay.querySelectorAll<HTMLElement>('.chat-subagent-pet')].every(subagentPet => {
				const rect = subagentPet.getBoundingClientRect();
				const input = firstParent.getBoundingClientRect();
				return rect.left >= input.left - 0.1 && rect.right <= input.right + 0.1 && rect.top >= root.getBoundingClientRect().top - 0.1 && rect.bottom <= input.top + 0.1 && subagentPet.querySelector('img')?.getAttribute('src')?.includes('buddy-idle-');
			}));
			const crowdedCount = overlay.querySelectorAll('.chat-subagent-pet').length;
			assert.ok(crowdedCount > 0 && crowdedCount < 10);
			checkBounds(crowdedCount);
			root.style.height = '640px';
			firstParent.style.top = '180px';
			firstParent.style.width = '400px';
			layout();
			await waitForPetAnimation(() => overlay.querySelectorAll('.chat-subagent-pet').length === 10);
			await waitForPetAnimation(() => [...overlay.querySelectorAll<HTMLElement>('.chat-subagent-pet')].every(pet => pet.querySelector('img')?.getAttribute('src')?.includes('buddy-idle-') && pet.getAnimations().length === 0));
			checkBounds(10);
		});
	}

	for (const reducedMotion of [false, true]) {
		for (const stackingLimit of [false, true]) {
			test(`subagent pets wait without overlap at the ${stackingLimit ? 'stacking limit' : 'platform capacity'} (${reducedMotion ? 'reduced motion' : 'animated'})`, async () => {
				const { widget, firstHost, overlay, firstParent, root, service } = createHostTransitionHarness(reducedMotion, undefined, undefined, undefined, undefined, false, service => service.setHorizontalPosition(0), { random: () => 0 });
				service.setScale(stackingLimit ? 3 : 1);
				root.style.height = '900px';
				firstParent.style.top = stackingLimit ? '540px' : '48px';
				firstParent.style.width = stackingLimit ? '240px' : '84px';
				const changed = disposables.add(new Emitter<ChatResponseModelChangeReason>());
				const tools = Array.from({ length: 10 }, (_, index) => createSubagentTool(`subagent-${index}`));
				widget.setHost({ ...firstHost, model: constObservable(createSubagentTestModel(tools, changed.event)) });
				const count = stackingLimit ? 6 : 2;
				const initial = [...overlay.querySelectorAll<HTMLElement>('.chat-subagent-pet')];
				assert.strictEqual(initial.length, count);
				const size = stackingLimit ? 72 : 24;
				const tops = initial.map(pet => Number.parseFloat(pet.style.top));
				assert.deepStrictEqual({
					height: Math.max(...tops) + size - Math.min(...tops),
					noOverlap: tops.every((top, index) => tops.slice(index + 1).every(other => top + size <= other + 0.01 || other + size <= top + 0.01)),
				}, { height: stackingLimit ? 432 : 48, noOverlap: true });
				// A finished waiting subagent must not take the next free place.
				tools[count].toolSpecificData = { kind: 'subagent', isActive: false };
				changed.fire({ reason: 'other' });
				assert.deepStrictEqual([...overlay.querySelectorAll('.chat-subagent-pet')], initial);
				tools[0].toolSpecificData = { kind: 'subagent', isActive: false };
				changed.fire({ reason: 'other' });
				await waitForPetAnimation(() => overlay.querySelectorAll('.chat-subagent-pet').length === count);
				// eslint-disable-next-line local/code-no-bracket-notation-for-identifiers -- Verify waiting identity and stable existing pets.
				const pets = widget['_subagentPets'];
				assert.deepStrictEqual({
					waitingPetShown: pets.has(JSON.stringify(['request', `subagent-${count + 1}`])),
					survivors: [...overlay.querySelectorAll('.chat-subagent-pet')].slice(0, count - 1),
				}, { waitingPetShown: true, survivors: initial.slice(1) });
			});
		}

		for (const removedIndex of [0, 1]) {
			test(`subagent pets fall when their ${removedIndex === 0 ? 'bottom' : 'middle'} support finishes (${reducedMotion ? 'reduced motion' : 'animated'})`, () => {
				const { widget, firstHost, overlay, setReducedMotion } = createHostTransitionHarness(reducedMotion);
				const changed = disposables.add(new Emitter<ChatResponseModelChangeReason>());
				const tools = ['bottom', 'middle', 'top', 'neighbor'].map(id => createSubagentTool(id));
				widget.setHost({ ...firstHost, model: constObservable(createSubagentTestModel(tools, changed.event)) });
				const subagentPets = [...overlay.querySelectorAll<HTMLElement>('.chat-subagent-pet')];
				// A three-high stack on the input platform and an independent neighbor on the ground.
				subagentPets.forEach((subagentPet, index) => {
					subagentPet.getAnimations().forEach(animation => animation.cancel());
					setSubagentPetPosition(widget, subagentPet, index === 3 ? 96 : 48, index === 3 ? -24 : -(index + 1) * 24);
				});
				const neighborPosition = subagentPets[3].getBoundingClientRect().toJSON();
				tools[removedIndex].toolSpecificData = { kind: 'subagent', isActive: false };
				changed.fire({ reason: 'other' });
				assert.deepStrictEqual({
					remaining: [...overlay.querySelectorAll('.chat-subagent-pet')],
					tops: subagentPets.filter((_, index) => index !== removedIndex).map(subagentPet => subagentPet.style.top),
					falling: subagentPets[2].getAnimations().length > 0,
					neighbor: subagentPets[3].getBoundingClientRect().toJSON(),
				}, { remaining: subagentPets.filter((_, index) => index !== removedIndex), tops: ['-24px', '-48px', '-24px'], falling: !reducedMotion, neighbor: neighborPosition });
				// Removing the next support mid-fall must continue from the currently rendered position.
				for (const animation of subagentPets[2].getAnimations()) {
					animation.pause();
				}
				const previousTop = subagentPets[2].getBoundingClientRect().top - overlay.getBoundingClientRect().top;
				tools[1 - removedIndex].toolSpecificData = { kind: 'subagent', isActive: false };
				changed.fire({ reason: 'other' });
				assert.strictEqual(subagentPets[2].style.top, '-24px');
				if (!reducedMotion) {
					assert.ok(Math.abs(Number.parseFloat((subagentPets[2].getAnimations()[0].effect as KeyframeEffect).getKeyframes()[0].top as string) - previousTop) < 0.1);
					setReducedMotion(true);
				}
				assert.deepStrictEqual({
					falling: subagentPets[2].getAnimations().length > 0,
					bottom: subagentPets[2].getBoundingClientRect().bottom,
				}, { falling: false, bottom: overlay.getBoundingClientRect().top });
			});
		}
	}

	test('waiting subagent pets appear when a platform change creates space', () => {
		const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		disposables.add(toDisposable(() => clock.restore()));
		const { widget, firstHost, overlay, firstParent, platformChanged } = createHostTransitionHarness(true);
		let platformWidth = 20;
		widget.setHost({ ...firstHost, model: constObservable(createSubagentTestModel([createSubagentTool('waiting')])), getPlatforms: () => {
			const bounds = firstParent.getBoundingClientRect();
			return [{ left: bounds.left + (bounds.width - platformWidth) / 2, right: bounds.left + (bounds.width + platformWidth) / 2, top: bounds.top - 30, isDefault: true }];
		} });
		assert.strictEqual(overlay.querySelectorAll('.chat-subagent-pet').length, 0);
		platformWidth = 400;
		platformChanged.fire();
		clock.tick(16);
		assert.strictEqual(overlay.querySelectorAll('.chat-subagent-pet').length, 1);
	});

	test('subagent pets keep a large initial group on the approval prompt', () => {
		const { widget, firstHost, overlay, firstParent, button } = createHostTransitionHarness(true);
		firstParent.style.width = '240px';
		button.style.left = '192px';
		const tools = Array.from({ length: 20 }, (_, index) => createSubagentTool(`subagent-${index}`));
		widget.setHost({ ...firstHost, model: constObservable(createSubagentTestModel(tools)), getPlatforms: () => {
			const bounds = firstParent.getBoundingClientRect();
			return [{ left: bounds.left + 20, right: bounds.right - 20, top: bounds.top - 60, isDefault: true }];
		} });
		const bounds = firstParent.getBoundingClientRect();
		const subagentPets = [...overlay.querySelectorAll<HTMLElement>('.chat-subagent-pet')];
		assert.deepStrictEqual({
			count: subagentPets.length,
			onPrompt: subagentPets.every(subagentPet => {
				const rect = subagentPet.getBoundingClientRect();
				return rect.bottom <= bounds.top - 60 + 0.1 && rect.left >= bounds.left + 20 - 0.1 && rect.right <= bounds.right - 20 + 0.1;
			}),
		}, { count: 10, onPrompt: true });
	});

	for (const reducedMotion of [false, true]) {
		test(`subagent pets fall and respawn when a prompt replaces their support (${reducedMotion ? 'reduced motion' : 'animated'})`, async () => {
			const { widget, firstHost, overlay, firstParent, root, platformChanged } = createHostTransitionHarness(reducedMotion);
			let promptVisible = false;
			const tools = ['first', 'second'].map(id => createSubagentTool(id));
			widget.setHost({ ...firstHost, model: constObservable(createSubagentTestModel(tools)), getPlatforms: () => {
				const bounds = firstParent.getBoundingClientRect();
				return [{ left: bounds.left, right: bounds.right, top: bounds.top - (promptVisible ? 60 : 0), isDefault: true }];
			} });
			const subagentPets = [...overlay.querySelectorAll<HTMLElement>('.chat-subagent-pet')];
			await waitForPetAnimation(() => subagentPets.every(subagentPet => subagentPet.getAnimations().length === 0 && subagentPet.querySelector('img')?.getAttribute('src')?.includes('buddy-idle-') === true));
			promptVisible = true;
			platformChanged.fire();
			assert.ok(subagentPets.every(subagentPet => Math.abs(Number.parseFloat(subagentPet.style.top) + 24 + overlay.getBoundingClientRect().top - root.getBoundingClientRect().bottom) < 0.1));
			await waitForPetAnimation(() => subagentPets.every(subagentPet => subagentPet.querySelector('img')?.getAttribute('src')?.includes('buddy-respawn-') === true));
			await waitForPetAnimation(() => subagentPets.every(subagentPet => subagentPet.getAnimations().length === 0 && subagentPet.querySelector('img')?.getAttribute('src')?.includes('buddy-idle-') === true));
			assert.deepStrictEqual({
				identity: [...overlay.querySelectorAll('.chat-subagent-pet')],
				onPrompt: subagentPets.every(subagentPet => subagentPet.getBoundingClientRect().bottom <= firstParent.getBoundingClientRect().top - 60 + 0.1),
			}, { identity: subagentPets, onPrompt: true });
			promptVisible = false;
			platformChanged.fire();
			await waitForPetAnimation(() => subagentPets.every(subagentPet => subagentPet.getAnimations().length === 0));
			assert.ok(subagentPets.every(subagentPet => subagentPet.getBoundingClientRect().bottom <= firstParent.getBoundingClientRect().top + 0.1));
		});
	}

	test('subagent pets cancel a pending prompt respawn when their subagent finishes', async () => {
		const { widget, firstHost, overlay, firstParent, platformChanged } = createHostTransitionHarness(true);
		const changed = disposables.add(new Emitter<ChatResponseModelChangeReason>());
		let promptVisible = false;
		const tool = createSubagentTool('subagent', 'Subagent');
		widget.setHost({ ...firstHost, model: constObservable(createSubagentTestModel([tool], changed.event)), getPlatforms: () => {
			const bounds = firstParent.getBoundingClientRect();
			return [{ left: bounds.left, right: bounds.right, top: bounds.top - (promptVisible ? 60 : 0), isDefault: true }];
		} });
		promptVisible = true;
		platformChanged.fire();
		const image = overlay.querySelector<HTMLImageElement>('.chat-subagent-pet img')!;
		await whenSpriteLoaded(image);
		assert.ok(image.getAttribute('src')?.includes('buddy-respawn-'));
		tool.toolSpecificData = { kind: 'subagent', isActive: false };
		changed.fire({ reason: 'other' });
		await waitForPetAnimation(() => !overlay.querySelector('.chat-subagent-pet, .chat-subagent-pet-despawning'));
		assert.strictEqual(overlay.querySelectorAll('.chat-subagent-pet, .chat-subagent-pet-despawning').length, 0);
	});

	test('subagent pets update appearance and motion settings while active', async () => {
		const { widget, firstHost, button, overlay, service, setReducedMotion } = createHostTransitionHarness();
		const tool = createSubagentTool('subagent', 'Subagent');
		widget.setHost({ ...firstHost, model: constObservable(createSubagentTestModel([tool])) });
		const subagentPet = overlay.querySelector<HTMLElement>('.chat-subagent-pet')!;
		subagentPet.getAnimations().forEach(animation => animation.cancel());
		for (const scale of [1.6, 0.4, 1]) {
			service.setScale(scale);
			assert.strictEqual(Number.parseFloat(subagentPet.style.transform.slice(6)), scale * 0.5);
			assert.ok(Math.abs(subagentPet.getBoundingClientRect().width - button.getBoundingClientRect().width / 2) < 0.1);
		}
		const body = subagentPet.querySelector<HTMLImageElement>('img')!;
		await whenSpriteLoaded(body);
		setReducedMotion(true);
		await whenSpriteLoaded(body);
		assert.ok(body.getAttribute('src')?.endsWith('-96.png'));
		setReducedMotion(false);
		await whenSpriteLoaded(body);
		assert.ok(body.getAttribute('src')?.endsWith('.spritesheet.png'));
		service.unlockAchievement(ChatPetAchievementIds.Blobby);
		service.setColor('stable');
		await whenSpriteLoaded(body);
		assert.ok(body.getAttribute('src')?.includes('buddy-idle-stable'));
		service.setColor('#12abcd');
		assert.strictEqual(subagentPet.querySelector<HTMLElement>('.chat-pet-eyes')!.style.color, button.querySelector<HTMLElement>('.chat-pet-eyes')!.style.color);
		service.unlockAchievement(getChatPetAchievementForAccessory(ChatPetAccessoryIds.CowboyHat).id);
		service.setAccessory(ChatPetAccessoryIds.CowboyHat);
		const hat = subagentPet.querySelectorAll<HTMLImageElement>('img')[1];
		assert.ok(hat?.src.includes('/accessories/'));
		service.setAccessory(undefined);
		assert.strictEqual(subagentPet.querySelectorAll('img').length, 1);
	});

	test('subagent pets stop squishing when reduced motion is enabled during landing', async () => {
		const { widget, firstHost, overlay, setReducedMotion } = createHostTransitionHarness();
		const tool = createSubagentTool('subagent', 'Subagent');
		widget.setHost({ ...firstHost, model: constObservable(createSubagentTestModel([tool])) });
		const subagentPet = overlay.querySelector<HTMLElement>('.chat-subagent-pet')!;
		const image = subagentPet.querySelector<HTMLImageElement>('img')!;
		await whenSpriteLoaded(image);
		subagentPet.getAnimations()[0]?.dispatchEvent(new mainWindow.Event('finish'));
		await whenSpriteLoaded(image);
		assert.ok(image.getAttribute('src')?.includes('buddy-splat-'));
		setReducedMotion(true);
		await whenSpriteLoaded(image);
		assert.ok(image.getAttribute('src')?.includes('buddy-idle-'));
		assert.ok(image.getAttribute('src')?.endsWith('-96.png'));
		assert.ok(subagentPet.querySelector('.chat-pet-eyes.tracking'));
	});

	test('subagent pets squish on landing and return to their own idle animation', async () => {
		const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
		disposables.add(toDisposable(() => clock.restore()));
		const { widget, firstHost, overlay } = createHostTransitionHarness();
		const changed = disposables.add(new Emitter<ChatResponseModelChangeReason>());
		const tools = ['first', 'second'].map(id => createSubagentTool(id));
		widget.setHost({ ...firstHost, model: constObservable(createSubagentTestModel(tools, changed.event)) });
		const [first, second] = overlay.querySelectorAll<HTMLElement>('.chat-subagent-pet');
		for (const subagentPet of [first, second]) {
			for (const animation of subagentPet.getAnimations()) {
				animation.pause();
			}
		}
		const image = first.querySelector<HTMLImageElement>('img')!;
		const secondImage = second.querySelector<HTMLImageElement>('img')!;
		const eyes = first.querySelector<HTMLElement>('.chat-pet-eyes')!;
		await Promise.all([whenSpriteLoaded(image), whenSpriteLoaded(secondImage)]);
		const idleSource = image.getAttribute('src');
		const land = (subagentPet: HTMLElement) => subagentPet.getAnimations()[0]?.dispatchEvent(new mainWindow.Event('finish'));
		land(first);
		await whenSpriteLoaded(image);
		assert.deepStrictEqual({
			squishing: image.getAttribute('src')?.includes('buddy-splat-'),
			arriving: first.getAnimations().length > 0,
			idleEyes: eyes.classList.contains('tracking'),
			otherSource: secondImage.getAttribute('src'),
		}, { squishing: true, arriving: false, idleEyes: false, otherSource: idleSource });
		clock.tick(520);
		await whenSpriteLoaded(image);
		assert.deepStrictEqual({ source: image.getAttribute('src'), idleEyes: eyes.classList.contains('tracking') }, { source: idleSource, idleEyes: true });
		land(second);
		await whenSpriteLoaded(secondImage);
		tools[1].toolSpecificData = { kind: 'subagent', isActive: false };
		changed.fire({ reason: 'other' });
		land(second);
		clock.tick(900);
		assert.deepStrictEqual({ active: [...overlay.querySelectorAll('.chat-subagent-pet')], removed: !second.isConnected }, { active: [first], removed: true });
	});

	test('subagent pets use the reduced-motion disappearance sprite', () => {
		const { widget, firstHost, overlay } = createHostTransitionHarness(true);
		const changed = disposables.add(new Emitter<ChatResponseModelChangeReason>());
		const tool = createSubagentTool('subagent', 'Subagent');
		widget.setHost({ ...firstHost, model: constObservable(createSubagentTestModel([tool], changed.event)) });
		assert.ok(overlay.querySelector('.chat-subagent-pet'));
		const subagentPet = overlay.querySelector<HTMLElement>('.chat-subagent-pet')!;
		const image = subagentPet.querySelector<HTMLImageElement>('img')!;
		const idleSource = image.getAttribute('src');
		subagentPet.getAnimations()[0]?.dispatchEvent(new mainWindow.Event('finish'));
		assert.strictEqual(image.getAttribute('src'), idleSource);
		tool.toolSpecificData = { kind: 'subagent', isActive: false };
		changed.fire({ reason: 'other' });
		assert.ok(overlay.querySelector('.chat-subagent-pet-despawning img')?.getAttribute('src')?.endsWith('-96.png'));
	});

	test('subagent pets pause invisible sprites, resume independently, and unobserve after despawning', async () => {
		const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
		disposables.add(toDisposable(() => clock.restore()));
		let visibilityObserver: TestIntersectionObserver | undefined;
		class VisibilityObserver extends TestIntersectionObserver {
			constructor(callback: IntersectionObserverCallback) {
				super(callback);
				visibilityObserver = this;
			}
		}
		const { widget, firstHost, overlay } = createHostTransitionHarness(false, 'teleport', 'stable', VisibilityObserver, undefined, false, undefined, { random: () => 0 });
		const responseChanged = disposables.add(new Emitter<ChatResponseModelChangeReason>());
		const tool = createSubagentTool('subagent', 'Subagent');
		widget.setHost({ ...firstHost, model: constObservable(createSubagentTestModel([tool], responseChanged.event)) });
		const pet = overlay.querySelector<HTMLElement>('.chat-subagent-pet')!;
		pet.getAnimations().forEach(animation => animation.cancel());
		await whenSpriteLoaded(pet.querySelector<HTMLImageElement>('img')!);
		const draws = sinon.spy(pet.querySelector('canvas')!.getContext('2d')!, 'drawImage');
		disposables.add(toDisposable(() => draws.restore()));
		assert.ok(visibilityObserver);
		const unobserve = sinon.spy(visibilityObserver, 'unobserve');
		const snapshots: number[] = [];
		clock.tick(800);
		snapshots.push(draws.callCount);
		visibilityObserver.setVisible(false);
		clock.tick(1_200);
		snapshots.push(draws.callCount);
		// A subagent pet can be visible while the main pet remains outside the viewport.
		visibilityObserver.setVisible(true, pet);
		snapshots.push(draws.callCount);
		clock.tick(800);
		snapshots.push(draws.callCount);
		clock.tick(600);
		assert.ok(pet.querySelector('.chat-pet-eyes.blink'));
		visibilityObserver.setVisible(false, pet);
		assert.ok(!pet.querySelector('.chat-pet-eyes.blink'));
		tool.toolSpecificData = { kind: 'subagent', isActive: false };
		responseChanged.fire({ reason: 'other' });
		const observedWhileDespawning = !unobserve.calledWith(pet);
		clock.tick(2_000);
		assert.deepStrictEqual({ snapshots, observedWhileDespawning, removed: !pet.isConnected, unobserved: unobserve.calledWith(pet) }, {
			snapshots: [1, 1, 2, 3], observedWhileDespawning: true, removed: true, unobserved: true,
		});
	});

	test('subagent pets blink and move their eyes with their own idle frames', async () => {
		const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
		disposables.add(toDisposable(() => clock.restore()));
		const { widget, firstHost, overlay, setReducedMotion } = createSubagentPetTestHarness({ random: () => 0 });
		const tool = createSubagentTool('subagent', 'Subagent');
		widget.setHost({ ...firstHost, model: constObservable(createSubagentTestModel([tool])) });
		const subagentPet = overlay.querySelector<HTMLElement>('.chat-subagent-pet')!;
		// Exercise idle frames independently of the arrival and landing animation.
		subagentPet.getAnimations().forEach(animation => animation.cancel());
		const eyes = subagentPet.querySelector<HTMLElement>('.chat-pet-eyes')!;
		const pupil = subagentPet.querySelector<HTMLElement>('.chat-pet-pupil')!;
		await whenSpriteLoaded(subagentPet.querySelector<HTMLImageElement>('img')!);
		assert.ok(!eyes.classList.contains('bobbed'));
		clock.tick(800);
		assert.ok(eyes.classList.contains('bobbed'));
		clock.tick(600);
		assert.ok(eyes.classList.contains('blink'));
		assert.strictEqual(mainWindow.getComputedStyle(pupil).animationName, 'chat-pet-tall-eye-blink');
		pupil.dispatchEvent(new mainWindow.AnimationEvent('animationend', { animationName: 'chat-pet-tall-eye-blink' }));
		assert.ok(!eyes.classList.contains('blink'));
		clock.tick(600);
		assert.ok(!eyes.classList.contains('bobbed'));
		setReducedMotion(true);
		clock.tick(3_400);
		assert.ok(!eyes.classList.contains('blink'));
		assert.ok(!eyes.classList.contains('bobbed'));
	});

	for (const variant of ['stable', 'insiders'] as const) {
		for (const reducedMotion of [false, true]) {
			test(`paints only while a visible image-generation tool is active (${variant}, ${reducedMotion ? 'reduced motion' : 'animated'})`, async () => {
				const { widget, firstHost, button } = createHostTransitionHarness(reducedMotion, 'teleport', variant);
				const responseChanged = disposables.add(new Emitter<ChatResponseModelChangeReason>());
				const parts: IChatProgressResponseContent[] = [];
				const hasActiveRequest = observableValue('hasActiveRequest', true);
				const response = new class extends mock<IChatResponseModel>() {
					override readonly onDidChange = responseChanged.event;
					override readonly isPendingConfirmation = constObservable(undefined);
					override readonly response = new class extends mock<IResponse>() {
						override readonly value = parts;
					}();
				}();
				const request = new class extends mock<IChatRequestModel>() {
					override readonly response = response;
				}();
				const model = new class extends mock<IChatModel>() {
					override readonly onDidChange = Event.None;
					override getRequests(): IChatRequestModel[] { return [request]; }
					override readonly hasActiveRequest = hasActiveRequest;
					override readonly lastRequestObs = constObservable(request);
				}();
				const modelValue = observableValue<IChatModel | undefined>('model', model);
				widget.setHost({ ...firstHost, model: modelValue });

				const states: string[] = [];
				const recordState = async (state: string) => {
					await waitForPetAnimation(() => button.dataset.state === state);
					states.push(button.dataset.state!);
				};
				const createTool = (id: string, streaming = false) => new ChatToolInvocation(undefined, {
					id,
					displayName: id,
					modelDescription: 'Test tool',
					source: ToolDataSource.Internal,
				}, `call-${parts.length}`, undefined, {}, { startInStreaming: streaming });
				const addTool = (tool: ChatToolInvocation) => {
					parts.push(tool);
					responseChanged.fire({ reason: 'other' });
				};

				await recordState('rendering');
				const nativeTool = createTool('image_generation', true);
				addTool(nativeTool);
				await recordState('rendering');
				const preparingLabel = button.getAttribute('aria-label');
				nativeTool.requestConfirmation({ confirmationMessages: { title: 'Generate Image?' } });
				await recordState('rendering');
				const confirmation = nativeTool.state.get();
				assert.ok(confirmation.type === IChatToolInvocation.StateKind.WaitingForConfirmation);
				confirmation.confirm({ type: ToolConfirmKind.UserAction });
				await recordState('painting');
				const image = button.querySelector<HTMLImageElement>('.chat-pet-sprite:not(.hidden) img')!;
				const canvas = button.querySelector<HTMLCanvasElement>('.chat-pet-sprite:not(.hidden) canvas')!;
				const eyes = button.querySelector<HTMLElement>('.chat-pet-eyes')!;
				const painting = {
					source: image.getAttribute('src')?.endsWith(`buddy-painting-${variant}-96${reducedMotion ? '' : '.spritesheet'}.png`),
					imageSize: [image.naturalWidth, image.naturalHeight],
					canvasSize: [canvas.width, canvas.height],
					blinking: eyes.classList.contains('blinking'),
					tracking: eyes.classList.contains('tracking'),
					accessible: button.getAttribute('aria-label')?.startsWith('Painting an image.'),
				};

				const codexTool = createTool('image_gen.imagegen');
				addTool(codexTool);
				await nativeTool.didExecuteTool({ content: [] });
				await recordState('painting');
				await codexTool.didExecuteTool({ content: [] });
				await recordState('rendering');

				const metadataTool = createTool('custom_image_tool');
				addTool(metadataTool);
				await recordState('rendering');
				metadataTool.toolSpecificData = {
					kind: 'input',
					rawInput: '{}',
					imageGeneration: { requestedModel: { id: 'image-model' } },
				};
				await recordState('painting');
				metadataTool.presentation = ToolInvocationPresentation.Hidden;
				responseChanged.fire({ reason: 'other' });
				await recordState('rendering');
				metadataTool.presentation = undefined;
				responseChanged.fire({ reason: 'other' });
				await recordState('painting');
				metadataTool.didCancelTool({ type: ToolConfirmKind.Denied });
				await recordState('rendering');

				addTool(createTool('image_generation'));
				await recordState('painting');
				hasActiveRequest.set(false, undefined);
				await recordState('idle');
				hasActiveRequest.set(true, undefined);
				await recordState('painting');
				modelValue.set(undefined, undefined);
				await recordState('idle');

				assert.deepStrictEqual({ painting, preparingLabelDescribesPainting: preparingLabel?.startsWith('Painting an image.'), states, observingOldResponse: responseChanged.hasListeners() }, {
					painting: {
						source: true,
						imageSize: [192 * (reducedMotion ? 1 : 8), 96],
						canvasSize: [192, 96],
						blinking: true,
						tracking: false,
						accessible: true,
					},
					preparingLabelDescribesPainting: false,
					states: ['rendering', 'rendering', 'rendering', 'painting', 'painting', 'rendering', 'rendering', 'painting', 'rendering', 'painting', 'rendering', 'painting', 'idle', 'painting', 'idle'],
					observingOldResponse: false,
				});
			});
		}
	}

	test('painting keeps body-owned accessories and yields to gestures but not idle reactions', () => {
		assert.deepStrictEqual({
			sprites: [getChatPetSpriteName('painting', 'stable'), getChatPetSpriteName('painting', 'insiders')],
			rig: [getChatPetAccessoryRigFrame('painting', 0), getChatPetAccessoryRigFrame('painting', 7)],
			reducedMotionFrame: getChatPetReducedMotionRigFrame('painting'),
			eyeAnchors: [
				getChatPetEyeAccessoryAnchor('painting', 3, 'right', false, 192),
				getChatPetEyeAccessoryAnchor('painting', 3, 'left', false, 192),
			],
			states: [
				getChatPetRenderedState('painting', undefined, false),
				getChatPetRenderedState('painting', 'yapping', false),
				getChatPetRenderedState('painting', 'yappingMouthOpen', false),
				getChatPetRenderedState('painting', 'falling', false),
				getChatPetRenderedState('painting', undefined, true),
			],
			eyes: [doesChatPetStateTrackCursor('painting'), doesChatPetStateBlink('painting')],
			bounds: [
				getChatPetWideSpriteHorizontalOffset('painting', 'right', 903, 951, 0, 1000),
				getChatPetWideSpriteHorizontalOffset('painting', 'right', 905, 953, 0, 1000),
				getChatPetWideSpriteHorizontalOffset('painting', 'left', 49, 97, 0, 1000),
				getChatPetWideSpriteHorizontalOffset('painting', 'left', 47, 95, 0, 1000),
				getChatPetWideSpriteHorizontalOffset('painting', 'right', 810, 906, 0, 1000, 2),
			],
		}, {
			sprites: ['buddy-painting-stable', 'buddy-painting-insiders'],
			rig: [
				{ pose: 'upright', head: { x: 48, y: 40 }, rightEye: { x: 56, y: 56 } },
				{ pose: 'upright', head: { x: 48, y: 40 }, rightEye: { x: 56, y: 56 } },
			],
			reducedMotionFrame: 3,
			eyeAnchors: [{ x: 56, y: 56 }, { x: 136, y: 56 }],
			states: ['painting', 'painting', 'painting', 'falling', 'idle'],
			eyes: [false, true],
			bounds: [0, -1, 0, 1, -1],
		});
	});

	test('limits confirmation attention to two seconds', () => {
		assert.strictEqual(CHAT_PET_CONFIRMATION_ATTENTION_DURATION, 2_000);
	});

	test('shows the window pet only in the active VS Code window and pads every visible chat list', () => {
		assert.deepStrictEqual({
			visible: [
				isChatPetVisible(false, false),
				isChatPetVisible(true, false),
				isChatPetVisible(true, true),
			],
			listPadding: [
				getChatPetListPadding(false, false, 1),
				getChatPetListPadding(true, false, 2),
				getChatPetListPadding(true, true, 0.5),
				getChatPetListPadding(true, true, 1),
				getChatPetListPadding(true, true, 2),
			],
		}, {
			visible: [false, false, true],
			listPadding: [0, 0, 24, 48, 96],
		});
	});

	test('tracks only the active VS Code renderer window', () => {
		assert.deepStrictEqual({
			windowActive: [
				isChatPetWindowActive(1, 1),
				isChatPetWindowActive(2, 1),
				isChatPetWindowActive(1, 2),
			],
			claimOnConstruction: [
				shouldClaimChatPetWindowOnConstruction(true, true),
				shouldClaimChatPetWindowOnConstruction(true, false),
				shouldClaimChatPetWindowOnConstruction(false, true),
			],
		}, {
			windowActive: [true, false, false],
			claimOnConstruction: [true, false, false],
		});
	});

	test('blocks keyboard interaction while unavailable or already interacting', () => {
		assert.deepStrictEqual([
			isChatPetKeyboardInteractionEnabled(false, false, false, false),
			isChatPetKeyboardInteractionEnabled(true, true, false, false),
			isChatPetKeyboardInteractionEnabled(true, false, true, false),
			isChatPetKeyboardInteractionEnabled(true, false, false, true),
			isChatPetKeyboardInteractionEnabled(true, false, false, false),
		], [
			false,
			false,
			false,
			false,
			true,
		]);
	});

	test('restores a custom position or uses the default position when reopening', () => {
		assert.deepStrictEqual([
			getChatPetRestoredHorizontalPosition(undefined, 20, 220),
			getChatPetRestoredHorizontalPosition(0.3, 20, 220),
			getChatPetRestoredHorizontalPosition({ edge: 'left', inset: 50 }, 20, 220),
			getChatPetRestoredHorizontalPosition({ edge: 'left', inset: 50 }, 20, 420),
			getChatPetRestoredHorizontalPosition({ edge: 'right', inset: 50 }, 20, 220),
			getChatPetRestoredHorizontalPosition({ edge: 'right', inset: 50 }, 20, 420),
			getChatPetRestoredHorizontalPosition(0, 20, 220),
			getChatPetRestoredHorizontalPosition(1.1, 20, 220),
			getChatPetRelativeHorizontalPosition(80, 20, 220),
			getChatPetRelativeHorizontalPosition(0, 20, 220),
			getChatPetRelativeHorizontalPosition(240, 20, 220),
			getChatPetRelativeHorizontalPosition(20, 20, 20),
		], [
			188,
			80,
			70,
			70,
			170,
			370,
			20,
			220,
			0.3,
			0,
			1,
			undefined,
		]);
	});

	test('preserves the inset from the nearest edge while resizing', () => {
		const leftAnchor = getChatPetHorizontalAnchor(70, 20, 220);
		const rightAnchor = getChatPetHorizontalAnchor(170, 20, 220);
		assert.deepStrictEqual({
			leftAnchor,
			rightAnchor,
			centerAnchor: getChatPetHorizontalAnchor(120, 20, 220),
			leftNarrow: getChatPetAnchoredHorizontalPosition(leftAnchor, 20, 120),
			leftClamped: getChatPetAnchoredHorizontalPosition(leftAnchor, 20, 60),
			leftWide: getChatPetAnchoredHorizontalPosition(leftAnchor, 20, 220),
			rightNarrow: getChatPetAnchoredHorizontalPosition(rightAnchor, 20, 120),
			rightClamped: getChatPetAnchoredHorizontalPosition(rightAnchor, 20, 60),
			rightWide: getChatPetAnchoredHorizontalPosition(rightAnchor, 20, 220),
		}, {
			leftAnchor: { edge: 'left', inset: 50 },
			rightAnchor: { edge: 'right', inset: 50 },
			centerAnchor: { edge: 'left', inset: 100 },
			leftNarrow: 70,
			leftClamped: 60,
			leftWide: 70,
			rightNarrow: 70,
			rightClamped: 20,
			rightWide: 170,
		});
	});

	test('gives dragging precedence over base and transient states', () => {
		assert.deepStrictEqual([
			getChatPetRenderedState('rendering', undefined, false),
			getChatPetRenderedState('rendering', 'complete', false),
			getChatPetRenderedState('rendering', undefined, true),
			getChatPetRenderedState('rendering', 'complete', true),
			getChatPetRenderedState('idle', 'yappingMouthOpen', false),
			getChatPetRenderedState('typing', 'yappingMouthOpen', false),
			getChatPetRenderedState('rendering', 'yapping', false),
			getChatPetRenderedState('sleep', 'yappingMouthOpen', false),
		], [
			'rendering',
			'complete',
			'idle',
			'idle',
			'yappingMouthOpen',
			'typing',
			'rendering',
			'sleep',
		]);
	});

	test('sleeps after twenty seconds of inactivity', () => {
		assert.strictEqual(CHAT_PET_IDLE_SLEEP_DELAY, 20_000);
	});

	test('shows achievement attention for ten seconds', () => {
		assert.strictEqual(CHAT_PET_ACHIEVEMENT_UNLOCKED_DURATION, 10_000);
	});

	test('draws a centered gold star on the speech bubble effect grid', () => {
		const canvas = mainWindow.document.createElement('canvas');
		canvas.width = 96;
		canvas.height = 96;
		const context = canvas.getContext('2d');
		assert.ok(context);

		drawChatPetAchievementStar(context, 'stable');

		const imageData = context.getImageData(0, 0, canvas.width, canvas.height);
		const goldPixels: Array<readonly [number, number]> = [];
		for (let y = 0; y < canvas.height; y++) {
			for (let x = 0; x < canvas.width; x++) {
				const index = (y * canvas.width + x) * 4;
				if (imageData.data[index] === 255 && imageData.data[index + 1] === 205 && imageData.data[index + 2] === 15 && imageData.data[index + 3] === 255) {
					goldPixels.push([x, y]);
				}
			}
		}
		const rows = Array.from({ length: 5 }, (_, y) => Array.from({ length: 5 }, (_, x) => {
			const index = ((36 + y * 4) * canvas.width + 58 + x * 4) * 4;
			return imageData.data[index] === 255 && imageData.data[index + 1] === 205 && imageData.data[index + 2] === 15 ? '#' : '.';
		}).join(''));
		assert.deepStrictEqual({
			count: goldPixels.length,
			rows,
			bounds: [
				Math.min(...goldPixels.map(([x]) => x)),
				Math.min(...goldPixels.map(([, y]) => y)),
				Math.max(...goldPixels.map(([x]) => x)),
				Math.max(...goldPixels.map(([, y]) => y)),
			],
		}, {
			count: 208,
			rows: ['..#..', '.###.', '#####', '.#.#.', '#...#'],
			bounds: [58, 36, 77, 55],
		});
	});

	test('opens achievements when activated during the unlock state', () => {
		const parent = mainWindow.document.createElement('div');
		const dragBounds = mainWindow.document.createElement('div');
		const movementBounds = mainWindow.document.createElement('div');
		mainWindow.document.body.append(parent, dragBounds, movementBounds);
		const commands: string[] = [];
		const storageService = disposables.add(new TestStorageService());
		const service = disposables.add(new ChatPetService(storageService, new TestTelemetryService(), new NullLogService(), editorWindowEnvironment));
		const widget = disposables.add(new ChatPetWidget(
			createPetHost(parent, dragBounds, movementBounds),
			undefined,
			service,
			new TestAccessibilityService(),
			new class extends mock<IContextMenuService>() { }(),
			new class extends mock<ICommandService>() {
				override async executeCommand<R = unknown>(commandId: string): Promise<R | undefined> {
					commands.push(commandId);
					return undefined;
				}
			}(),
			new NullLogService(),
			new class extends mock<IHostService>() {
				override readonly hasFocus = true;
				override readonly onDidChangeFocus = Event.None;
				override readonly onDidChangeActiveWindow = Event.None;
			}(),
			workbenchInstantiationService(undefined, disposables),
		));
		disposables.add(toDisposable(() => {
			parent.remove();
			dragBounds.remove();
			movementBounds.remove();
		}));

		service.toggle();
		service.unlockAchievement(ChatPetAchievementIds.FirstChatMessage);
		const transientState = Reflect.get(widget, '_transientState');
		const stateBeforeActivation = transientState.get();
		(parent.querySelector('.chat-pet-button') as HTMLElement).click();

		assert.deepStrictEqual({
			stateBeforeActivation,
			stateAfterActivation: transientState.get(),
			commands,
		}, {
			stateBeforeActivation: 'achievementUnlocked',
			stateAfterActivation: undefined,
			commands: [CHAT_PET_OPEN_ACHIEVEMENTS_COMMAND_ID],
		});
	});

	test('selects the buddy for the product quality', () => {
		assert.deepStrictEqual([
			getChatPetBuddyName('stable'),
			getChatPetBuddyName('insider'),
			getChatPetBuddyName(undefined),
		], [
			'buddy-idle-stable',
			'buddy-idle-insiders',
			'buddy-idle-insiders',
		]);
	});

	test('resolves configured and product pet variants', () => {
		assert.deepStrictEqual([
			getChatPetVariant('stable', 'insider'),
			getChatPetVariant('insiders', 'stable'),
			getChatPetVariant(undefined, 'stable'),
			getChatPetVariant(undefined, 'insider'),
		], [
			'stable',
			'insiders',
			'stable',
			'insiders',
		]);
	});

	test('logs pet enablement at startup and when toggled', () => {
		const telemetryService = new TestTelemetryService();
		const service = disposables.add(new ChatPetService(disposables.add(new TestStorageService()), telemetryService, new NullLogService(), editorWindowEnvironment));

		service.toggle();
		service.toggle();

		assert.deepStrictEqual(telemetryService.events, [
			{ name: 'chatPetEnablement', data: { enabled: false, source: 'startup' } },
			{ name: 'chatPetEnablement', data: { enabled: true, source: 'change' } },
			{ name: 'chatPetEnablement', data: { enabled: false, source: 'change' } },
		]);
	});

	test('persists pet scale and position across windows, dismissal, and restart', () => {
		const storageService = disposables.add(new TestStorageService());
		const firstWindow = disposables.add(new ChatPetService(storageService, new TestTelemetryService(), new NullLogService(), editorWindowEnvironment));
		const secondWindow = disposables.add(new ChatPetService(storageService, new TestTelemetryService(), new NullLogService(), editorWindowEnvironment));
		firstWindow.toggle();
		firstWindow.setScale(1.4);
		firstWindow.setHorizontalPosition({ edge: 'left', inset: 48 });
		const dismissed = firstWindow.toggle();
		const restartedWindow = disposables.add(new ChatPetService(storageService, new TestTelemetryService(), new NullLogService(), editorWindowEnvironment));

		assert.deepStrictEqual({
			firstWindow: firstWindow.scale.get(),
			secondWindow: secondWindow.scale.get(),
			secondWindowPosition: secondWindow.horizontalPosition.get(),
			dismissed,
			restartedWindow: restartedWindow.scale.get(),
			restartedWindowPosition: restartedWindow.horizontalPosition.get(),
		}, {
			firstWindow: 1.4,
			secondWindow: 1.4,
			secondWindowPosition: { edge: 'left', inset: 48 },
			dismissed: false,
			restartedWindow: 1.4,
			restartedWindowPosition: { edge: 'left', inset: 48 },
		});
	});

	test('reads legacy proportional pet positions and migrates them when anchored', () => {
		const storageService = disposables.add(new TestStorageService());
		storageService.store('chat.vscodePet.horizontalPosition', 0.3, StorageScope.APPLICATION, StorageTarget.MACHINE);
		const legacyWindow = disposables.add(new ChatPetService(storageService, new TestTelemetryService(), new NullLogService(), editorWindowEnvironment));
		const legacyPosition = legacyWindow.horizontalPosition.get();
		legacyWindow.setHorizontalPosition({ edge: 'right', inset: 32 });
		const anchoredWindow = disposables.add(new ChatPetService(storageService, new TestTelemetryService(), new NullLogService(), editorWindowEnvironment));

		assert.deepStrictEqual({
			legacyPosition,
			stored: storageService.get('chat.vscodePet.horizontalPosition', StorageScope.APPLICATION),
			anchoredPosition: anchoredWindow.horizontalPosition.get(),
		}, {
			legacyPosition: 0.3,
			stored: 'right:32',
			anchoredPosition: { edge: 'right', inset: 32 },
		});
	});

	test('resets pet size to the default without changing the position', () => {
		const storageService = disposables.add(new TestStorageService());
		const firstWindow = disposables.add(new ChatPetService(storageService, new TestTelemetryService(), new NullLogService(), editorWindowEnvironment));
		const secondWindow = disposables.add(new ChatPetService(storageService, new TestTelemetryService(), new NullLogService(), editorWindowEnvironment));
		firstWindow.setScale(1.4);
		firstWindow.setHorizontalPosition(0.3);
		firstWindow.resetScale();
		const restartedWindow = disposables.add(new ChatPetService(storageService, new TestTelemetryService(), new NullLogService(), editorWindowEnvironment));

		assert.deepStrictEqual({
			firstWindow: firstWindow.scale.get(),
			secondWindow: secondWindow.scale.get(),
			restartedWindow: restartedWindow.scale.get(),
			storedScale: storageService.get('chat.vscodePet.scale', StorageScope.APPLICATION),
			restartedWindowPosition: restartedWindow.horizontalPosition.get(),
		}, {
			firstWindow: 1,
			secondWindow: 1,
			restartedWindow: 1,
			storedScale: undefined,
			restartedWindowPosition: 0.3,
		});
	});

	test('persists idempotent achievements and synchronizes the selected accessory', () => {
		const storageService = disposables.add(new TestStorageService());
		const firstService = disposables.add(new ChatPetService(storageService, new TestTelemetryService(), new NullLogService(), editorWindowEnvironment));
		const secondService = disposables.add(new ChatPetService(storageService, new TestTelemetryService(), new NullLogService(), editorWindowEnvironment));
		const unlocks: string[] = [];
		const synchronizedUnlocks: string[] = [];
		disposables.add(firstService.onDidUnlockAchievement(id => unlocks.push(id)));
		disposables.add(secondService.onDidUnlockAchievement(id => synchronizedUnlocks.push(id)));

		assert.strictEqual(firstService.unlockAchievement(ChatPetAchievementIds.FirstChatMessage), false);
		firstService.toggle();
		assert.strictEqual(firstService.unlockAchievement(ChatPetAchievementIds.FirstChatMessage), true);
		assert.strictEqual(firstService.unlockAchievement(ChatPetAchievementIds.FirstChatMessage), false);
		firstService.setAccessory(ChatPetAccessoryIds.CowboyHat);
		const unseenBeforeAcknowledgement = {
			first: firstService.unseenAchievements.get(),
			second: secondService.unseenAchievements.get(),
		};
		const markedSeen = firstService.markAchievementSeen(ChatPetAchievementIds.FirstChatMessage);

		assert.deepStrictEqual({
			unlocks,
			synchronizedUnlocks,
			firstUnlocked: firstService.unlockedAchievements.get(),
			secondUnlocked: secondService.unlockedAchievements.get(),
			firstAccessory: firstService.selectedAccessory.get(),
			secondAccessory: secondService.selectedAccessory.get(),
			storedAchievement: storageService.getBoolean('chat.vscodePet.achievement.firstChatMessage', StorageScope.APPLICATION_SHARED),
			storedAccessory: storageService.get('chat.vscodePet.accessory', StorageScope.APPLICATION_SHARED),
			unseenBeforeAcknowledgement,
			markedSeen,
			firstUnseen: firstService.unseenAchievements.get(),
			secondUnseen: secondService.unseenAchievements.get(),
		}, {
			unlocks: [ChatPetAchievementIds.FirstChatMessage],
			synchronizedUnlocks: [ChatPetAchievementIds.FirstChatMessage],
			firstUnlocked: [ChatPetAchievementIds.FirstChatMessage],
			secondUnlocked: [ChatPetAchievementIds.FirstChatMessage],
			firstAccessory: ChatPetAccessoryIds.CowboyHat,
			secondAccessory: ChatPetAccessoryIds.CowboyHat,
			storedAchievement: true,
			storedAccessory: ChatPetAccessoryIds.CowboyHat,
			unseenBeforeAcknowledgement: {
				first: [ChatPetAchievementIds.FirstChatMessage],
				second: [ChatPetAchievementIds.FirstChatMessage],
			},
			markedSeen: true,
			firstUnseen: [],
			secondUnseen: [],
		});
	});

	test('gives each window kind its own hat, including no hat, until a hat is chosen for both', () => {
		const storageService = disposables.add(new TestStorageService());
		const editorWindow = disposables.add(new ChatPetService(storageService, new TestTelemetryService(), new NullLogService(), editorWindowEnvironment));
		const agentsWindow = disposables.add(new ChatPetService(storageService, new TestTelemetryService(), new NullLogService(), agentsWindowEnvironment));
		const getStoredAccessories = () => ['chat.vscodePet.accessory', 'chat.vscodePet.accessory.editor', 'chat.vscodePet.accessory.agents'].map(key => storageService.get(key, StorageScope.APPLICATION_SHARED));
		editorWindow.toggle();
		editorWindow.unlockAchievement(ChatPetAchievementIds.FirstChatMessage);
		editorWindow.unlockAchievement(ChatPetAchievementIds.AgentChangesReviewed);
		editorWindow.setAccessory(ChatPetAccessoryIds.CowboyHat);
		agentsWindow.setAccessory(undefined, 'agents');
		editorWindow.setAccessory(ChatPetAccessoryIds.BambooHat, 'editor');
		const separate = {
			editorWindow: editorWindow.selectedAccessory.get(),
			agentsWindow: agentsWindow.selectedAccessory.get(),
			agentsSeenFromEditor: editorWindow.getWindowAccessory('agents').get(),
			stored: getStoredAccessories(),
		};
		storageService.store('chat.vscodePet.accessory.editor', 'unknown', StorageScope.APPLICATION_SHARED, StorageTarget.USER);
		const unknownOverride = editorWindow.selectedAccessory.get();
		agentsWindow.setAccessory(ChatPetAccessoryIds.BambooHat);

		assert.deepStrictEqual({
			separate,
			unknownOverride,
			both: { editorWindow: editorWindow.selectedAccessory.get(), agentsWindow: agentsWindow.selectedAccessory.get(), stored: getStoredAccessories() },
		}, {
			separate: {
				editorWindow: ChatPetAccessoryIds.BambooHat,
				agentsWindow: undefined,
				agentsSeenFromEditor: undefined,
				stored: [ChatPetAccessoryIds.CowboyHat, ChatPetAccessoryIds.BambooHat, 'none'],
			},
			unknownOverride: ChatPetAccessoryIds.CowboyHat,
			both: { editorWindow: ChatPetAccessoryIds.BambooHat, agentsWindow: ChatPetAccessoryIds.BambooHat, stored: [ChatPetAccessoryIds.BambooHat, undefined, undefined] },
		});
	});

	test('starts fresh with no achievements and resets persisted developer state', () => {
		const storageService = disposables.add(new TestStorageService());
		const service = disposables.add(new ChatPetService(storageService, new TestTelemetryService(), new NullLogService(), editorWindowEnvironment));
		const freshUnlocked = service.unlockedAchievements.get();
		service.toggle();
		service.unlockAchievement(ChatPetAchievementIds.FirstChatMessage);
		service.setAccessory(ChatPetAccessoryIds.CowboyHat);
		service.setScale(1.4);
		service.setHorizontalPosition(0.3);
		storageService.store('chat.vscodePet.achievement.chatFork', true, StorageScope.APPLICATION_SHARED, StorageTarget.USER);
		storageService.store('chat.vscodePet.achievement.chatFork', true, StorageScope.APPLICATION, StorageTarget.USER);
		const disabledUnlock = service.unlockAchievement(ChatPetAchievementIds.QueueOrSteeringMessage);
		service.resetAchievements();
		storageService.store('chat.vscodePet.achievementCatalogVersion', 3, StorageScope.APPLICATION_SHARED, StorageTarget.USER);
		const migratedService = disposables.add(new ChatPetService(storageService, new TestTelemetryService(), new NullLogService(), editorWindowEnvironment));

		assert.deepStrictEqual({
			freshUnlocked,
			disabledUnlock,
			unlocked: service.unlockedAchievements.get(),
			unseen: service.unseenAchievements.get(),
			accessory: service.selectedAccessory.get(),
			scale: service.scale.get(),
			horizontalPosition: service.horizontalPosition.get(),
			storedFirstMessage: storageService.getBoolean('chat.vscodePet.achievement.firstChatMessage', StorageScope.APPLICATION_SHARED, false),
			storedDisabled: storageService.getBoolean('chat.vscodePet.achievement.modelSwitch', StorageScope.APPLICATION_SHARED, false),
			storedChatForkShared: storageService.getBoolean('chat.vscodePet.achievement.chatFork', StorageScope.APPLICATION_SHARED, false),
			storedChatForkLocal: storageService.getBoolean('chat.vscodePet.achievement.chatFork', StorageScope.APPLICATION, false),
			migratedUnlocks: migratedService.unlockedAchievements.get(),
		}, {
			freshUnlocked: [],
			disabledUnlock: false,
			unlocked: [],
			unseen: [],
			accessory: undefined,
			scale: 1.4,
			horizontalPosition: 0.3,
			storedFirstMessage: false,
			storedDisabled: false,
			storedChatForkShared: false,
			storedChatForkLocal: false,
			migratedUnlocks: [],
		});
	});

	test('preserves achievements while disabled and rejects locked or malformed accessories', () => {
		const storageService = disposables.add(new TestStorageService());
		storageService.store('chat.vscodePet.accessory', 'unknown', StorageScope.APPLICATION_SHARED, StorageTarget.USER);
		const service = disposables.add(new ChatPetService(storageService, new TestTelemetryService(), new NullLogService(), editorWindowEnvironment));

		assert.throws(() => service.setAccessory(ChatPetAccessoryIds.PartyHat), /disabled/);
		service.toggle();
		service.unlockAchievement(ChatPetAchievementIds.RequestRevision);
		service.setAccessory(ChatPetAccessoryIds.TopHatMonocle);
		service.toggle();

		assert.deepStrictEqual({
			enabled: service.enabled.get(),
			unlocked: service.unlockedAchievements.get(),
			accessory: service.selectedAccessory.get(),
		}, {
			enabled: false,
			unlocked: [ChatPetAchievementIds.RequestRevision],
			accessory: ChatPetAccessoryIds.TopHatMonocle,
		});
	});

	test('migrates legacy achievement rewards and selected accessories', () => {
		const storageService = disposables.add(new TestStorageService());
		storageService.store('chat.vscodePet.achievement.checkpointRestore', true, StorageScope.APPLICATION, StorageTarget.USER);
		storageService.store('chat.vscodePet.achievement.requestRevision', true, StorageScope.APPLICATION, StorageTarget.USER);
		storageService.store('chat.vscodePet.achievement.modelSwitch', true, StorageScope.APPLICATION, StorageTarget.USER);
		storageService.store('chat.vscodePet.accessory', ChatPetAccessoryIds.BaseballCap, StorageScope.APPLICATION, StorageTarget.USER);

		const service = disposables.add(new ChatPetService(storageService, new TestTelemetryService(), new NullLogService(), editorWindowEnvironment));

		assert.deepStrictEqual({
			unlocked: service.unlockedAchievements.get(),
			accessory: service.selectedAccessory.get(),
			sharedRequestRevision: storageService.getBoolean('chat.vscodePet.achievement.requestRevision', StorageScope.APPLICATION_SHARED),
			sharedModelSwitch: storageService.getBoolean('chat.vscodePet.achievement.modelSwitch', StorageScope.APPLICATION_SHARED),
			sharedAccessory: storageService.get('chat.vscodePet.accessory', StorageScope.APPLICATION_SHARED),
		}, {
			unlocked: [
				ChatPetAchievementIds.RequestRevision,
				ChatPetAchievementIds.FirstChatMessage,
				ChatPetAchievementIds.ModelSwitch,
			],
			accessory: undefined,
			sharedRequestRevision: true,
			sharedModelSwitch: true,
			sharedAccessory: ChatPetAccessoryIds.BaseballCap,
		});
	});

	test('migrates app-local achievements after another app advanced the shared catalog', () => {
		const storageService = disposables.add(new TestStorageService());
		storageService.store('chat.vscodePet.achievementCatalogVersion', 4, StorageScope.APPLICATION_SHARED, StorageTarget.USER);
		storageService.store('chat.vscodePet.achievement.requestRevision', true, StorageScope.APPLICATION, StorageTarget.USER);
		storageService.store('chat.vscodePet.achievement.modelSwitch', true, StorageScope.APPLICATION, StorageTarget.USER);
		storageService.store('chat.vscodePet.accessory', ChatPetAccessoryIds.PartyHat, StorageScope.APPLICATION, StorageTarget.USER);

		const service = disposables.add(new ChatPetService(storageService, new TestTelemetryService(), new NullLogService(), editorWindowEnvironment));

		assert.deepStrictEqual({
			unlocked: service.unlockedAchievements.get(),
			accessory: service.selectedAccessory.get(),
			sharedRequestRevision: storageService.getBoolean('chat.vscodePet.achievement.requestRevision', StorageScope.APPLICATION_SHARED),
			sharedModelSwitch: storageService.getBoolean('chat.vscodePet.achievement.modelSwitch', StorageScope.APPLICATION_SHARED),
			sharedChatOutputCopied: storageService.getBoolean('chat.vscodePet.achievement.chatOutputCopied', StorageScope.APPLICATION_SHARED),
			sharedQueueOrSteeringMessage: storageService.getBoolean('chat.vscodePet.achievement.queueOrSteeringMessage', StorageScope.APPLICATION_SHARED),
			sharedAccessory: storageService.get('chat.vscodePet.accessory', StorageScope.APPLICATION_SHARED),
		}, {
			unlocked: [
				ChatPetAchievementIds.RequestRevision,
				ChatPetAchievementIds.ModelSwitch,
			],
			accessory: undefined,
			sharedRequestRevision: true,
			sharedModelSwitch: true,
			sharedChatOutputCopied: true,
			sharedQueueOrSteeringMessage: true,
			sharedAccessory: ChatPetAccessoryIds.PartyHat,
		});
	});

	test('replays version 2 reward mappings from shared achievement state', () => {
		const storageService = disposables.add(new TestStorageService());
		storageService.store('chat.vscodePet.achievementCatalogVersion', 2, StorageScope.APPLICATION_SHARED, StorageTarget.USER);
		storageService.store('chat.vscodePet.achievement.requestRevision', true, StorageScope.APPLICATION_SHARED, StorageTarget.USER);
		storageService.store('chat.vscodePet.achievement.modelSwitch', true, StorageScope.APPLICATION_SHARED, StorageTarget.USER);

		const service = disposables.add(new ChatPetService(storageService, new TestTelemetryService(), new NullLogService(), editorWindowEnvironment));

		assert.deepStrictEqual({
			unlocked: service.unlockedAchievements.get(),
			catalogVersion: storageService.getNumber('chat.vscodePet.achievementCatalogVersion', StorageScope.APPLICATION_SHARED),
		}, {
			unlocked: [
				ChatPetAchievementIds.RequestRevision,
				ChatPetAchievementIds.ModelSwitch,
			],
			catalogVersion: 4,
		});
	});

	test('preserves the Cowboy Hat from the former fork achievement', () => {
		const storageService = disposables.add(new TestStorageService());
		storageService.store('chat.vscodePet.achievementCatalogVersion', 3, StorageScope.APPLICATION_SHARED, StorageTarget.USER);
		storageService.store('chat.vscodePet.achievement.chatFork', true, StorageScope.APPLICATION_SHARED, StorageTarget.USER);
		storageService.store('chat.vscodePet.accessory', ChatPetAccessoryIds.CowboyHat, StorageScope.APPLICATION_SHARED, StorageTarget.USER);

		const service = disposables.add(new ChatPetService(storageService, new TestTelemetryService(), new NullLogService(), editorWindowEnvironment));

		assert.deepStrictEqual({
			unlocked: service.unlockedAchievements.get(),
			accessory: service.selectedAccessory.get(),
			catalogVersion: storageService.getNumber('chat.vscodePet.achievementCatalogVersion', StorageScope.APPLICATION_SHARED),
		}, {
			unlocked: [ChatPetAchievementIds.FirstChatMessage],
			accessory: ChatPetAccessoryIds.CowboyHat,
			catalogVersion: 4,
		});
	});

	test('detects user-authored customizations', () => {
		assert.deepStrictEqual([
			isUserAuthoredChatPetCustomization('local', false),
			isUserAuthoredChatPetCustomization('user', undefined),
			isUserAuthoredChatPetCustomization('extension', false),
			isUserAuthoredChatPetCustomization('plugin', false),
			isUserAuthoredChatPetCustomization('builtin', true),
			isUserAuthoredChatPetCustomization('local', true),
		], [true, true, false, false, false, false]);
	});

	test('unlocks browser sharing only after sharing succeeds', () => {
		assert.deepStrictEqual([
			shouldUnlockChatPetIntegratedBrowserShare(false, false),
			shouldUnlockChatPetIntegratedBrowserShare(false, true),
			shouldUnlockChatPetIntegratedBrowserShare(true, false),
			shouldUnlockChatPetIntegratedBrowserShare(true, true),
		], [false, false, false, true]);
	});

	test('recognizes only an explicit Interactive to Autopilot switch', () => {
		assert.deepStrictEqual([
			didExplicitlyEnableChatPetAutopilot('interactive', 'plan'),
			didExplicitlyEnableChatPetAutopilot('plan', 'autopilot'),
			didExplicitlyEnableChatPetAutopilot('interactive', 'autopilot'),
			didExplicitlyEnableChatPetAutopilot('autopilot', 'autopilot'),
		], [false, false, true, false]);
	});

	test('defines unique hats and a color customization reward', () => {
		const accessoryIds = chatPetAchievements.flatMap(achievement => achievement.accessories.map(accessory => accessory.id));
		assert.deepStrictEqual({
			count: chatPetAchievements.length,
			achievementIds: chatPetAchievements.map(achievement => achievement.id),
			accessoryIds,
			uniqueAccessoryCount: new Set(accessoryIds).size,
			atlasNames: chatPetAchievements.flatMap(achievement => achievement.accessories.map(accessory => accessory.atlasName)),
			atlasCellSizes: chatPetAchievements.flatMap(achievement => achievement.accessories.map(accessory => accessory.atlasCellSize ?? 64)),
			rewardCounts: chatPetAchievements.map(achievement => achievement.accessories.length),
			coversAntennae: chatPetAchievements.every(achievement => achievement.accessories.every(accessory => accessory.coversAntennae)),
			crownAccessoryId: ChatPetAccessoryIds.Crown,
			disabledAchievementIds: disabledChatPetAchievements.map(achievement => achievement.id),
			disabledAccessoryIds: disabledChatPetAchievements.flatMap(achievement => achievement.accessories.map(accessory => accessory.id)),
		}, {
			count: 14,
			achievementIds: [
				ChatPetAchievementIds.RequestRevision,
				ChatPetAchievementIds.FirstChatMessage,
				ChatPetAchievementIds.IntegratedBrowserShared,
				ChatPetAchievementIds.ModelSwitch,
				ChatPetAchievementIds.McpServerPresent,
				ChatPetAchievementIds.CustomSkillPresent,
				ChatPetAchievementIds.AgentsWindowOpened,
				ChatPetAchievementIds.CreatePullRequest,
				ChatPetAchievementIds.AgentEditKept,
				ChatPetAchievementIds.AgentChangesReviewed,
				ChatPetAchievementIds.ChatReferenceOpened,
				ChatPetAchievementIds.UsefulOutputCopied,
				ChatPetAchievementIds.AutopilotEnabled,
				ChatPetAchievementIds.Blobby,
			],
			accessoryIds: [
				ChatPetAccessoryIds.TopHatMonocle,
				ChatPetAccessoryIds.CowboyHat,
				ChatPetAccessoryIds.BaseballCap,
				ChatPetAccessoryIds.ConstructionHardHat,
				ChatPetAccessoryIds.FirefighterHelmet,
				ChatPetAccessoryIds.Crown,
				ChatPetAccessoryIds.PropellerHat,
				ChatPetAccessoryIds.DarkSailorHat,
				ChatPetAccessoryIds.WhiteChefHat,
				ChatPetAccessoryIds.BambooHat,
				ChatPetAccessoryIds.StrawHat,
				ChatPetAccessoryIds.PinkPartyHat,
				ChatPetAccessoryIds.WizardHat,
			],
			uniqueAccessoryCount: 13,
			atlasNames: [
				'grand-top-hat-monocle',
				'cowboy-hat',
				'baseball-cap',
				'construction-hard-hat',
				'firefighter-helmet',
				'crown',
				'propeller-hat',
				'dark-sailor-hat',
				'white-chef-hat',
				'bamboo-hat',
				'straw-hat',
				'pink-party-hat',
				'wizard-hat',
			],
			atlasCellSizes: Array(13).fill(96),
			rewardCounts: [...Array(13).fill(1), 0],
			coversAntennae: true,
			crownAccessoryId: 'crown',
			disabledAchievementIds: [
				ChatPetAchievementIds.InstructionPresent,
				ChatPetAchievementIds.QueueOrSteeringMessage,
				ChatPetAchievementIds.ChatOutputCopied,
				ChatPetAchievementIds.ImageRequest,
			],
			disabledAccessoryIds: [
				ChatPetAccessoryIds.SailorHat,
				ChatPetAccessoryIds.SpinnerHat,
				ChatPetAccessoryIds.PartyHat,
				ChatPetAccessoryIds.ArtistBeret,
			],
		});
	});

	test('keeps legacy disabled hats out of the enabled catalog', () => {
		const enabledAccessoryIds = new Set(chatPetAchievements.flatMap(achievement => achievement.accessories.map(accessory => accessory.id)));
		const disabledAccessoryIds = new Set(disabledChatPetAchievements.flatMap(achievement => achievement.accessories.map(accessory => accessory.id)));
		const legacyDisabledAccessoryIds = [
			ChatPetAccessoryIds.SailorHat,
			ChatPetAccessoryIds.SpinnerHat,
			ChatPetAccessoryIds.PartyHat,
			ChatPetAccessoryIds.ArtistBeret,
		];

		assert.deepStrictEqual(legacyDisabledAccessoryIds.map(id => ({
			id,
			enabled: enabledAccessoryIds.has(id),
			disabled: disabledAccessoryIds.has(id),
		})), legacyDisabledAccessoryIds.map(id => ({ id, enabled: false, disabled: true })));
	});

	test('maps every newly added hat to a distinct achievement', () => {
		const achievementIds = [
			ChatPetAchievementIds.AgentChangesReviewed,
			ChatPetAchievementIds.ChatReferenceOpened,
			ChatPetAchievementIds.UsefulOutputCopied,
			ChatPetAchievementIds.AutopilotEnabled,
			ChatPetAchievementIds.AgentsWindowOpened,
			ChatPetAchievementIds.CreatePullRequest,
			ChatPetAchievementIds.AgentEditKept,
		];

		assert.deepStrictEqual({
			firstMessageRewards: getChatPetAchievement(ChatPetAchievementIds.FirstChatMessage).accessories.map(accessory => accessory.id),
			newAchievements: achievementIds.map(id => {
				const achievement = getChatPetAchievement(id);
				return { title: achievement.title, reward: achievement.accessories[0]?.id };
			}),
		}, {
			firstMessageRewards: [ChatPetAccessoryIds.CowboyHat],
			newAchievements: [
				{ title: 'Trust but Verify', reward: ChatPetAccessoryIds.BambooHat },
				{ title: 'Follow the Trail', reward: ChatPetAccessoryIds.StrawHat },
				{ title: 'Copy That', reward: ChatPetAccessoryIds.PinkPartyHat },
				{ title: 'Party Mode', reward: ChatPetAccessoryIds.WizardHat },
				{ title: 'Mission Control', reward: ChatPetAccessoryIds.PropellerHat },
				{ title: 'Ship it', reward: ChatPetAccessoryIds.DarkSailorHat },
				{ title: 'Let it cook', reward: ChatPetAccessoryIds.WhiteChefHat },
			],
		});
	});

	test('rewards keeping agent edits with the white chef hat', () => {
		const letItCook = getChatPetAchievement(ChatPetAchievementIds.AgentEditKept);

		assert.deepStrictEqual({
			title: letItCook.title,
			description: letItCook.description,
			hint: letItCook.hint,
			accessoryIds: letItCook.accessories.map(accessory => accessory.id),
		}, {
			title: 'Let it cook',
			description: 'You kept a change prepared by Chat.',
			hint: 'Give a good idea time to come together.',
			accessoryIds: [ChatPetAccessoryIds.WhiteChefHat],
		});
	});

	test('rewards Create PR with the dark sailor hat and the Agents window with the propeller hat', () => {
		const shipIt = getChatPetAchievement(ChatPetAchievementIds.CreatePullRequest);
		const missionControl = getChatPetAchievement(ChatPetAchievementIds.AgentsWindowOpened);

		assert.deepStrictEqual({
			shipIt: {
				title: shipIt.title,
				description: shipIt.description,
				hint: shipIt.hint,
				accessoryIds: shipIt.accessories.map(accessory => accessory.id),
			},
			missionControl: {
				title: missionControl.title,
				accessoryIds: missionControl.accessories.map(accessory => accessory.id),
			},
		}, {
			shipIt: {
				title: 'Ship it',
				description: 'You used Create PR in the Agents window.',
				hint: 'When the changes are ready, send them on their way.',
				accessoryIds: [ChatPetAccessoryIds.DarkSailorHat],
			},
			missionControl: {
				title: 'Mission Control',
				accessoryIds: [ChatPetAccessoryIds.PropellerHat],
			},
		});
	});

	test('rewards model changes with the hard hat and custom skills with the crown', () => {
		const modelSwitch = getChatPetAchievement(ChatPetAchievementIds.ModelSwitch);
		const customSkill = getChatPetAchievement(ChatPetAchievementIds.CustomSkillPresent);

		assert.deepStrictEqual({
			modelSwitch: {
				title: modelSwitch.title,
				description: modelSwitch.description,
				accessoryId: modelSwitch.accessories[0]?.id,
			},
			customSkill: {
				title: customSkill.title,
				description: customSkill.description,
				accessoryId: customSkill.accessories[0]?.id,
			},
		}, {
			modelSwitch: {
				title: 'Model Citizen',
				description: 'You selected a different model from the model picker.',
				accessoryId: ChatPetAccessoryIds.ConstructionHardHat,
			},
			customSkill: {
				title: 'Skilled Builder',
				description: 'You added a custom skill.',
				accessoryId: ChatPetAccessoryIds.Crown,
			},
		});
	});

	test('reveals locked hints and rewards without exposing achievement identity or exact requirements', () => {
		const lockedPresentation = getChatPetAchievementPresentation(chatPetAchievements[0], false);

		assert.deepStrictEqual({
			lockedPresentation,
			lockedSerializationContainsTitle: JSON.stringify(lockedPresentation).includes(chatPetAchievements[0].title),
			lockedSerializationContainsDescription: JSON.stringify(lockedPresentation).includes(chatPetAchievements[0].description),
			lockedSerializationContainsExactRequirement: JSON.stringify(lockedPresentation).includes('Edit and resend an earlier chat request.'),
			lockedSerializationContainsReward: chatPetAchievements[0].accessories.some(accessory => JSON.stringify(lockedPresentation).includes(accessory.label)),
		}, {
			lockedPresentation: {
				locked: true,
				id: ChatPetAchievementIds.RequestRevision,
				hint: 'An earlier request may deserve a second pass.',
				rewardLabels: ['Grand Top Hat & Monocle'],
			},
			lockedSerializationContainsTitle: false,
			lockedSerializationContainsDescription: false,
			lockedSerializationContainsExactRequirement: false,
			lockedSerializationContainsReward: true,
		});
	});

	test('cycles through click interactions without repeating and reserves one percent each for icon and yapping', () => {
		const interactionInterval = 0.98 / 6;
		assert.strictEqual(CHAT_PET_ICON_TRANSFORMATION_CHANCE, 1 / 100);
		assert.strictEqual(CHAT_PET_YAPPING_CHANCE, 1 / 100);
		assert.deepStrictEqual([
			getChatPetClickInteraction(0),
			getChatPetClickInteraction(0.009_999),
			getChatPetClickInteraction(0.01),
			getChatPetClickInteraction(0.019_999),
			getChatPetClickInteraction(0.02),
			getChatPetClickInteraction(0.02 + interactionInterval * 1.5),
			getChatPetClickInteraction(0.02 + interactionInterval * 2.5),
			getChatPetClickInteraction(0.02 + interactionInterval * 3.5),
			getChatPetClickInteraction(0.02 + interactionInterval * 4.5),
			getChatPetClickInteraction(0.02 + interactionInterval * 5.5),
			getChatPetClickInteraction(0.99),
			getChatPetClickInteraction(0.02, 'buttonPress'),
			getChatPetClickInteraction(0.99, 'worry'),
		], [
			'complete',
			'complete',
			'yapping',
			'yapping',
			'buttonPress',
			'love',
			'cool',
			'sing',
			'speechless',
			'worry',
			'worry',
			'love',
			'speechless',
		]);
	});

	test('blinks fixed eyes during typing, love, and button press', () => {
		assert.deepStrictEqual([
			doesChatPetStateBlink('typing'),
			doesChatPetStateBlink('love'),
			doesChatPetStateBlink('buttonPress'),
			doesChatPetStateBlink('buttonPress', 4),
			doesChatPetStateBlink('buttonPress', 5),
			doesChatPetStateBlink('idle'),
			doesChatPetStateBlink('rendering'),
			doesChatPetStateBlink(undefined),
		], [
			true,
			true,
			true,
			true,
			false,
			false,
			false,
			false,
		]);
	});

	test('varies blink timing independently between breaths', () => {
		const clock = sinon.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
		const changes: { readonly time: number; readonly blinking: boolean }[] = [];
		const randomValues = [0, 0.5, 1];
		const controller = disposables.add(new ChatPetBlinkController(blinking => changes.push({ time: Date.now(), blinking }), () => randomValues.shift() ?? 1));
		controller.setEnabled(true);
		clock.tick(1_400);
		clock.tick(260);
		controller.onAnimationComplete();
		clock.tick(2_400);
		clock.tick(260);
		controller.onAnimationComplete();
		clock.tick(3_400);
		clock.tick(260);
		controller.onAnimationComplete();
		controller.setEnabled(false);

		assert.deepStrictEqual({
			delays: [getChatPetBlinkDelay(0), getChatPetBlinkDelay(0.5), getChatPetBlinkDelay(1)],
			changes,
		}, {
			delays: [1_400, 2_400, 3_400],
			changes: [
				{ time: 1_400, blinking: true },
				{ time: 1_660, blinking: false },
				{ time: 4_060, blinking: true },
				{ time: 4_320, blinking: false },
				{ time: 7_720, blinking: true },
				{ time: 7_980, blinking: false },
			],
		});
	});

	test('disables cursor tracking for fixed-eye sprite states', () => {
		assert.deepStrictEqual({
			idle: doesChatPetStateTrackCursor('idle'),
			sleep: doesChatPetStateTrackCursor('sleep'),
			waking: doesChatPetStateTrackCursor('waking'),
			typing: doesChatPetStateTrackCursor('typing'),
			rendering: doesChatPetStateTrackCursor('rendering'),
			buttonPress: doesChatPetStateTrackCursor('buttonPress'),
			complete: doesChatPetStateTrackCursor('complete'),
			jump: doesChatPetStateTrackCursor('jump'),
			love: doesChatPetStateTrackCursor('love'),
			cool: doesChatPetStateTrackCursor('cool'),
			yapping: doesChatPetStateTrackCursor('yapping'),
			yappingMouthOpen: doesChatPetStateTrackCursor('yappingMouthOpen'),
			sing: doesChatPetStateTrackCursor('sing'),
			speechless: doesChatPetStateTrackCursor('speechless'),
			worry: doesChatPetStateTrackCursor('worry'),
			dizzy: doesChatPetStateTrackCursor('dizzy'),
			falling: doesChatPetStateTrackCursor('falling'),
			wallImpact: doesChatPetStateTrackCursor('wallImpact'),
			splat: doesChatPetStateTrackCursor('splat'),
		}, {
			idle: true,
			sleep: false,
			waking: false,
			typing: false,
			rendering: true,
			buttonPress: false,
			complete: false,
			jump: false,
			love: false,
			cool: false,
			yapping: true,
			yappingMouthOpen: false,
			sing: false,
			speechless: false,
			worry: false,
			dizzy: false,
			falling: false,
			wallImpact: false,
			splat: false,
		});
	});

	test('tracks body facing while idle and locks it during animations', () => {
		const controller = new ChatPetFacingController();
		const directions = [controller.direction];

		controller.setState('idle', false);
		directions.push(controller.update(-10, 0));
		controller.setState('typing', false);
		directions.push(controller.update(10, 0));
		controller.setState('buttonPress', false);
		directions.push(controller.update(10, 0));
		controller.setState('sing', false);
		directions.push(controller.update(10, 0));
		controller.setState('idle', false);
		directions.push(controller.update(10, 0));
		controller.setState('idle', true);
		directions.push(controller.update(-10, 0));

		assert.deepStrictEqual(directions, [
			'right',
			'left',
			'left',
			'left',
			'left',
			'right',
			'right',
		]);
	});

	test('snapshots the splat direction after falling and locks it during the animation', () => {
		const controller = new ChatPetFacingController();

		controller.setState('falling', false);
		const fallingDirection = controller.update(-10, 0);
		const splatDirection = controller.snapToCursor(-10, 0);
		controller.setState('splat', false);
		const splatDirectionAfterPointerMove = controller.update(10, 0);

		assert.deepStrictEqual({
			fallingDirection,
			splatDirection,
			splatDirectionAfterPointerMove,
		}, {
			fallingDirection: 'right',
			splatDirection: 'left',
			splatDirectionAfterPointerMove: 'left',
		});
	});

	test('gets dizzy after rapid direction changes and resets slow sequences', () => {
		const controller = new ChatPetDirectionChangeController(3, 500);

		assert.deepStrictEqual([
			controller.record('left', 0),
			controller.record('left', 50),
			controller.record('right', 100),
			controller.record('left', 200),
			controller.record('right', 300),
			controller.record('left', 400),
			controller.record('right', 1_000),
			controller.record('left', 1_100),
			controller.record('right', 1_200),
		], [
			false,
			false,
			false,
			false,
			true,
			false,
			false,
			false,
			true,
		]);
	});

	test('maps activity and interaction states to their sprites', () => {
		assert.deepStrictEqual([
			getChatPetSpriteName('complete', 'insider'),
			getChatPetSpriteName('buttonPress', 'insider'),
			getChatPetSpriteName('sleep', 'insider'),
			getChatPetSpriteName('waking', 'stable'),
			getChatPetSpriteName('typing', 'insider'),
			getChatPetSpriteName('rendering', 'stable'),
			getChatPetSpriteName('achievementUnlocked', 'stable'),
			getChatPetSpriteName('cool', 'stable'),
			getChatPetSpriteName('yappingMouthOpen', 'insider'),
			getChatPetSpriteName('sing', 'stable'),
			getChatPetSpriteName('sing', 'insider'),
			getChatPetSpriteName('speechless', 'stable'),
			getChatPetSpriteName('speechless', 'insider'),
			getChatPetSpriteName('worry', 'stable'),
			getChatPetSpriteName('worry', 'insider'),
			getChatPetSpriteName('dizzy', 'stable'),
			getChatPetSpriteName('dizzy', 'insider'),
			getChatPetSpriteName('falling', 'stable'),
			getChatPetSpriteName('wallImpact', 'stable'),
			getChatPetSpriteName('wallImpact', 'insider'),
			getChatPetSpriteName('jump', 'stable'),
			getChatPetSpriteName('jump', 'insider'),
			getChatPetSpriteName('splat', 'insider'),
		], [
			'buddy-idle-insiders',
			'buddy-press-button-insiders',
			'buddy-sleep-insiders',
			'buddy-waking-stable',
			'buddy-typing-insiders',
			'buddy-rendering-stable',
			'buddy-rendering-stable',
			'buddy-cool-stable',
			'buddy-yapping-insiders',
			'buddy-sing-stable',
			'buddy-sing-insiders',
			'buddy-speechless-stable',
			'buddy-speechless-insiders',
			'buddy-worry-stable',
			'buddy-worry-insiders',
			'buddy-dizzy-stable',
			'buddy-dizzy-insiders',
			'buddy-falling-stable',
			'buddy-wall-impact-stable',
			'buddy-wall-impact-insiders',
			'buddy-jump-stable',
			'buddy-jump-insiders',
			'buddy-splat-insiders',
		]);
	});

	test('maps every runtime state to a body-owned accessory track', () => {
		assert.deepStrictEqual([
			'idle', 'sleep', 'waking', 'typing', 'rendering', 'painting', 'achievementUnlocked', 'buttonPress', 'complete', 'love', 'clapping', 'jump', 'cool', 'yapping', 'yappingMouthOpen', 'sing', 'speechless', 'worry', 'dizzy', 'falling', 'wallImpact', 'splat',
		].map(state => getChatPetAccessoryTrack(state as Parameters<typeof getChatPetAccessoryTrack>[0])), [
			'idle', 'sleep', 'waking', 'typing', 'rendering', 'painting', 'rendering', 'buttonPress', 'idle', 'love', 'clapping', 'jump', 'cool', 'idle', 'yapping', 'sing', 'speechless', 'worry', 'dizzy', 'falling', 'wallImpact', 'splat',
		]);
	});

	test('maps exceptional body geometry to canonical accessory rig poses and anchors', () => {
		assert.deepStrictEqual({
			poses: [
				getChatPetAccessoryRigPose('idle'),
				getChatPetAccessoryRigPose('sleep'),
				getChatPetAccessoryRigPose('waking', 3),
				getChatPetAccessoryRigPose('jump'),
				getChatPetAccessoryRigPose('wallImpact'),
				getChatPetAccessoryRigPose('splat', 0),
				getChatPetAccessoryRigPose('splat', 3),
			],
			idleBob: [getChatPetAccessoryRigFrame('idle', 19), getChatPetAccessoryRigFrame('idle', 20)],
			bodyTranslations: [
				getChatPetAccessoryRigFrame('rendering', 19),
				getChatPetAccessoryRigFrame('rendering', 20),
				getChatPetAccessoryRigFrame('sleep', 2),
				getChatPetAccessoryRigFrame('sleep', 3),
				getChatPetAccessoryRigFrame('waking', 0),
				getChatPetAccessoryRigFrame('waking', 3),
			],
			jump: [getChatPetAccessoryRigFrame('jump', 1), getChatPetAccessoryRigFrame('jump', 4)],
			sing: getChatPetAccessoryRigFrame('sing', 0),
			worry: [getChatPetAccessoryRigFrame('worry', 0), getChatPetAccessoryRigFrame('worry', 1)],
			splat: [getChatPetAccessoryRigFrame('splat', 0), getChatPetAccessoryRigFrame('splat', 3)],
			eyeSlotAvailability: [
				getChatPetAccessoryRigFrame('sing', 0).rightEye !== undefined,
				getChatPetAccessoryRigFrame('love', 0).rightEye !== undefined,
				getChatPetAccessoryRigFrame('complete', 0).rightEye !== undefined,
				getChatPetAccessoryRigFrame('cool', 0).rightEye !== undefined,
				getChatPetAccessoryRigFrame('dizzy', 0).rightEye !== undefined,
				getChatPetAccessoryRigFrame('wallImpact', 0).rightEye !== undefined,
				getChatPetAccessoryRigFrame('splat', 0).rightEye !== undefined,
				getChatPetAccessoryRigFrame('splat', 3).rightEye !== undefined,
			],
			headSlotAvailability: [
				getChatPetAccessoryRigFrame('idle', 0).head !== undefined,
				getChatPetAccessoryRigFrame('love', 0).head !== undefined,
				getChatPetAccessoryRigFrame('complete', 0).head !== undefined,
				getChatPetAccessoryRigFrame('dizzy', 0).head !== undefined,
				getChatPetAccessoryRigFrame('wallImpact', 0).head !== undefined,
			],
			antennaeOcclusionBounds: [
				getChatPetAntennaeOcclusionBounds('idle', 0),
				getChatPetAntennaeOcclusionBounds('idle', 20),
				getChatPetAntennaeOcclusionBounds('sleep', 4),
				getChatPetAntennaeOcclusionBounds('jump', 1),
				getChatPetAntennaeOcclusionBounds('splat', 0),
				getChatPetAntennaeOcclusionBounds('wallImpact', 0),
				getChatPetAntennaeOcclusionBounds('love', 0),
			],
			eyeFacingAnchors: [
				getChatPetEyeAccessoryAnchor('idle', 0, 'right', false),
				getChatPetEyeAccessoryAnchor('idle', 0, 'left', false),
				getChatPetEyeAccessoryAnchor('idle', 0, 'left', true),
				getChatPetEyeAccessoryAnchor('sleep', 0, 'left', false, 120),
				getChatPetEyeAccessoryAnchor('typing', 0, 'left', false, 168),
				getChatPetEyeAccessoryAnchor('buttonPress', 0, 'left', false, 160),
				getChatPetEyeAccessoryAnchor('sing', 0, 'left', false, 164),
			],
			monocleMotion: {
				breathing: [
					getChatPetEyeAccessoryAnchor('idle', 0, 'right', false),
					getChatPetEyeAccessoryAnchor('idle', 20, 'right', false),
				],
				gaze: [
					getChatPetEyeAccessoryGazeOffset([-1, -1]),
					getChatPetEyeAccessoryGazeOffset([0, 0]),
					getChatPetEyeAccessoryGazeOffset([1, 1]),
				],
			},
			reducedMotionFrames: [
				getChatPetReducedMotionRigFrame('idle'),
				getChatPetReducedMotionRigFrame('sleep'),
				getChatPetReducedMotionRigFrame('waking'),
				getChatPetReducedMotionRigFrame('buttonPress'),
				getChatPetReducedMotionRigFrame('love'),
				getChatPetReducedMotionRigFrame('splat'),
			],
		}, {
			poses: ['upright', 'sleeping', 'upright', 'airborne', 'impact', 'splat', 'upright'],
			idleBob: [
				{ pose: 'upright', head: { x: 48, y: 40 }, rightEye: { x: 56, y: 56 } },
				{ pose: 'upright', head: { x: 48, y: 44 }, rightEye: { x: 56, y: 60 } },
			],
			bodyTranslations: [
				{ pose: 'upright', head: { x: 48, y: 40 }, rightEye: { x: 56, y: 56 } },
				{ pose: 'upright', head: { x: 48, y: 44 }, rightEye: { x: 56, y: 60 } },
				{ pose: 'sleeping', head: { x: 48, y: 40 }, rightEye: { x: 56, y: 64 } },
				{ pose: 'sleeping', head: { x: 48, y: 44 }, rightEye: { x: 56, y: 64 } },
				{ pose: 'sleeping', head: { x: 48, y: 44 }, rightEye: { x: 56, y: 64 } },
				{ pose: 'upright', head: { x: 48, y: 40 }, rightEye: { x: 56, y: 56 } },
			],
			jump: [
				{ pose: 'airborne', head: { x: 48, y: 56 }, rightEye: { x: 56, y: 64 } },
				{ pose: 'airborne', head: { x: 48, y: 64 }, rightEye: { x: 56, y: 64 } },
			],
			sing: { pose: 'upright', head: { x: 48, y: 60 }, rightEye: { x: 56, y: 72 } },
			worry: [
				{ pose: 'upright', head: { x: 48, y: 40 }, rightEye: undefined },
				{ pose: 'upright', head: { x: 48, y: 40 }, rightEye: undefined, mirrorsHeadAccessory: true },
			],
			splat: [
				{ pose: 'splat', head: { x: 48, y: 80 }, rightEye: undefined },
				{ pose: 'upright', head: { x: 48, y: 40 }, rightEye: { x: 56, y: 56 } },
			],
			eyeSlotAvailability: [true, false, false, false, false, false, false, true],
			headSlotAvailability: [true, false, false, false, true],
			antennaeOcclusionBounds: [
				{ x: 16, y: -8, width: 64, height: 40 },
				{ x: 16, y: -4, width: 64, height: 40 },
				{ x: 16, y: -4, width: 64, height: 40 },
				{ x: 16, y: 8, width: 64, height: 40 },
				{ x: 16, y: 32, width: 64, height: 40 },
				{ x: 16, y: 24, width: 64, height: 8 },
				undefined,
			],
			eyeFacingAnchors: [
				{ x: 56, y: 56 },
				{ x: 40, y: 56 },
				{ x: 56, y: 56 },
				{ x: 64, y: 64 },
				{ x: 112, y: 56 },
				{ x: 104, y: 56 },
				{ x: 108, y: 72 },
			],
			monocleMotion: {
				breathing: [
					{ x: 56, y: 56 },
					{ x: 56, y: 60 },
				],
				gaze: [
					[-4, -4],
					[0, 0],
					[4, 4],
				],
			},
			reducedMotionFrames: [0, 4, 7, 4, 5, 3],
		});
	});

	test('validates exact body and accessory atlas dimensions', () => {
		const source = getChatPetAccessoryImageSource({
			id: ChatPetAccessoryIds.CowboyHat,
			label: 'Cowboy Hat',
			atlasName: 'cowboy-hat',
			atlasCellSize: 96,
		});
		const compactSource = getChatPetAccessoryImageSource({
			id: ChatPetAccessoryIds.TopHatMonocle,
			label: 'Grand Top Hat & Monocle',
			atlasName: 'grand-top-hat-monocle',
		});

		assert.deepStrictEqual({
			isAtlas: source.url.endsWith('/cowboy-hat.png'),
			cellSize: source.cellSize,
			compactCellSize: compactSource.cellSize,
			bodyValid: hasChatPetBodyImageDimensions({ naturalWidth: 336, naturalHeight: 96 }, 168, 96, 2),
			bodyWrongWidth: hasChatPetBodyImageDimensions({ naturalWidth: 168, naturalHeight: 96 }, 168, 96, 2),
			wideAccessoryValid: hasChatPetAccessoryImageDimensions({ naturalWidth: 384, naturalHeight: 288 }, source),
			compactAccessoryValid: hasChatPetAccessoryImageDimensions({ naturalWidth: 256, naturalHeight: 192 }, compactSource),
			accessoryWrongSize: hasChatPetAccessoryImageDimensions({ naturalWidth: 256, naturalHeight: 192 }, source),
		}, {
			isAtlas: true,
			cellSize: 96,
			compactCellSize: 64,
			bodyValid: true,
			bodyWrongWidth: false,
			wideAccessoryValid: true,
			compactAccessoryValid: true,
			accessoryWrongSize: false,
		});
	});

	test('preserves the source animation timing', () => {
		assert.deepStrictEqual([
			getChatPetFrameDurations('idle'),
			getChatPetFrameDurations('sleep'),
			getChatPetFrameDurations('waking'),
			getChatPetFrameDurations('typing'),
			getChatPetFrameDurations('rendering'),
			getChatPetFrameDurations('painting'),
			getChatPetFrameDurations('buttonPress'),
			getChatPetFrameDurations('clapping'),
			getChatPetFrameDurations('love'),
			getChatPetFrameDurations('cool'),
			getChatPetFrameDurations('sing'),
			getChatPetFrameDurations('speechless'),
			getChatPetFrameDurations('worry'),
			getChatPetFrameDurations('dizzy'),
			getChatPetFrameDurations('yapping'),
			getChatPetFrameDurations('yappingMouthOpen'),
			getChatPetFrameDurations('falling'),
			getChatPetFrameDurations('wallImpact'),
			getChatPetFrameDurations('jump'),
			getChatPetFrameDurations('splat'),
			getChatPetRespawnFrameDurations(),
			getChatPetSpeechFrameDurations(),
		], [
			Array.from({ length: 50 }, () => 40),
			Array.from({ length: 8 }, () => 300),
			[160, 100, 80, 90, 90, 90, 100, 170],
			[320, 480],
			Array.from({ length: 50 }, () => 40),
			[240, 160, 180, 220, 180, 160, 240, 320],
			[500, 300, 350, 250, 450, 1_000],
			[80, 40, 40, 40, 80, 40, 40, 40, 40, 80, 40, 40, 80],
			[200, 200, 380, 100, 80, 1_980],
			[600, 120, 120, 120, 160, 80, 80, 80, 1_640],
			[180, 180, 180, 180],
			[400, 120, 1_000, 120, 1_080],
			[600, 600],
			Array.from({ length: 8 }, () => 120),
			[],
			[],
			[120, 80, 80, 120, 80, 80],
			[],
			[70, 80, 90, 160, 100, 100],
			[120, 100, 100, 200],
			[120, 100, 120, 240, 100, 120],
			[220, 220, 220, 100, 160, 180],
		]);
	});

	test('selects animation frames and completes on the final frame', () => {
		const frameDurations = [100, 50, 150];
		assert.deepStrictEqual([
			getChatPetAnimationFrame([], 0, 1),
			getChatPetAnimationFrame(frameDurations, -1, 1),
			getChatPetAnimationFrame(frameDurations, 99, 1),
			getChatPetAnimationFrame(frameDurations, 100, 1),
			getChatPetAnimationFrame(frameDurations, 149, 1),
			getChatPetAnimationFrame(frameDurations, 150, 1),
			getChatPetAnimationFrame(frameDurations, 299, 1),
			getChatPetAnimationFrame(frameDurations, 300, 1),
			getChatPetAnimationFrame(frameDurations, 300, Infinity),
			getChatPetAnimationFrame(frameDurations, 600, 2),
			getChatPetAnimationFrame(frameDurations, -1, 1, true),
			getChatPetAnimationFrame(frameDurations, 149, 1, true),
			getChatPetAnimationFrame(frameDurations, 150, 1, true),
			getChatPetAnimationFrame(frameDurations, 199, 1, true),
			getChatPetAnimationFrame(frameDurations, 200, 1, true),
			getChatPetAnimationFrame(frameDurations, 299, 1, true),
			getChatPetAnimationFrame(frameDurations, 300, 1, true),
		], [
			{ frameIndex: 0, complete: true },
			{ frameIndex: 0, complete: false, nextFrameDelay: 100 },
			{ frameIndex: 0, complete: false, nextFrameDelay: 1 },
			{ frameIndex: 1, complete: false, nextFrameDelay: 50 },
			{ frameIndex: 1, complete: false, nextFrameDelay: 1 },
			{ frameIndex: 2, complete: false, nextFrameDelay: 150 },
			{ frameIndex: 2, complete: false, nextFrameDelay: 1 },
			{ frameIndex: 2, complete: true },
			{ frameIndex: 0, complete: false, nextFrameDelay: 100 },
			{ frameIndex: 2, complete: true },
			{ frameIndex: 2, complete: false, nextFrameDelay: 150 },
			{ frameIndex: 2, complete: false, nextFrameDelay: 1 },
			{ frameIndex: 1, complete: false, nextFrameDelay: 50 },
			{ frameIndex: 1, complete: false, nextFrameDelay: 1 },
			{ frameIndex: 0, complete: false, nextFrameDelay: 100 },
			{ frameIndex: 0, complete: false, nextFrameDelay: 1 },
			{ frameIndex: 0, complete: true },
		]);
	});

	test('matches sprite sources without browser URL normalization', () => {
		const source = 'vscode-file://vscode-app/Applications/Visual Studio Code - Insiders.app/pet.gif';
		const image = document.createElement('img');
		image.src = source;

		assert.deepStrictEqual([
			image.src === source,
			isChatPetImageSource(image, source),
		], [
			false,
			true,
		]);
	});

	test('maps the cursor to pixel-snapped gaze directions', () => {
		assert.deepStrictEqual([
			getChatPetGazeDirection(10, 0, 0, 0),
			getChatPetGazeDirection(10, 10, 0, 0),
			getChatPetGazeDirection(0, 10, 0, 0),
			getChatPetGazeDirection(-10, 10, 0, 0),
			getChatPetGazeDirection(-10, 0, 0, 0),
			getChatPetGazeDirection(-10, -10, 0, 0),
			getChatPetGazeDirection(0, -10, 0, 0),
			getChatPetGazeDirection(10, -10, 0, 0),
			getChatPetGazeDirection(0, 0, 0, 0),
		], [
			[1, 0],
			[1, 1],
			[0, 1],
			[-1, 1],
			[-1, 0],
			[-1, -1],
			[0, -1],
			[1, -1],
			[0, 0],
		]);
	});

	test('clamps horizontal movement to the input bounds', () => {
		assert.deepStrictEqual([
			getChatPetHorizontalPosition(-20, 10, 100),
			getChatPetHorizontalPosition(50, 10, 100),
			getChatPetHorizontalPosition(120, 10, 100),
			getChatPetHorizontalPosition(20, 40, 20),
		], [
			10,
			50,
			100,
			40,
		]);
	});

	test('places the default position thirty-two pixels from the right edge', () => {
		assert.deepStrictEqual([
			getChatPetDefaultHorizontalPosition(0, 100),
			getChatPetDefaultHorizontalPosition(20, 120),
			getChatPetDefaultHorizontalPosition(40, 20),
		], [
			68,
			88,
			40,
		]);
	});

	test('changes size in twenty-percent steps with only a minimum', () => {
		assert.deepStrictEqual([
			getChatPetScale(1, 0.2),
			getChatPetScale(1, -0.2),
			getChatPetScale(0.4, -0.2),
			getChatPetScale(10, 0.2),
		], [
			1.2,
			0.8,
			0.4,
			10.2,
		]);
	});

	test('clamps two-dimensional dragging to the chat bounds', () => {
		assert.deepStrictEqual([
			getChatPetDragPosition(-20, -40, 10, 100, -300, 200),
			getChatPetDragPosition(50, -100, 10, 100, -300, 200),
			getChatPetDragPosition(120, 240, 10, 100, -300, 200),
		], [
			[10, -40],
			[50, -100],
			[100, 200],
		]);
	});

	test('turns recent directional flicks into bounded throws', () => {
		assert.deepStrictEqual([
			getChatPetThrowVelocity([{ x: 0, y: 0, time: 0 }, { x: 60, y: 10, time: 40 }, { x: 120, y: 20, time: 80 }], 100),
			getChatPetThrowVelocity([{ x: 200, y: 100, time: 0 }, { x: 150, y: 60, time: 50 }, { x: 120, y: 40, time: 80 }], 90),
			getChatPetThrowVelocity([{ x: 0, y: 0, time: 0 }, { x: 40, y: 0, time: 100 }], 100),
			getChatPetThrowVelocity([{ x: 0, y: 0, time: 0 }, { x: 50, y: 100, time: 50 }], 50),
			getChatPetThrowVelocity([{ x: 0, y: 0, time: 0 }, { x: 70, y: 90, time: 100 }], 100),
			getChatPetThrowVelocity([{ x: 0, y: 100, time: 0 }, { x: 0, y: -20, time: 80 }], 80),
			getChatPetThrowVelocity([{ x: 0, y: 0, time: 0 }, { x: 240, y: 320, time: 40 }], 40),
			getChatPetThrowVelocity([{ x: 0, y: 0, time: 0 }, { x: 120, y: 0, time: 80 }], 161),
		], [
			{ x: 1_500, y: 250 },
			{ x: -1_000, y: -750 },
			undefined,
			{ x: 1_000, y: 2_000 },
			{ x: 700, y: 900 },
			{ x: 0, y: -1_500 },
			{ x: 1_440, y: 1_920 },
			undefined,
		]);
	});

	test('preserves gravity direction through a shorter wall rebound', () => {
		assert.deepStrictEqual({
			impactDuration: CHAT_PET_WALL_IMPACT_DURATION,
			downward: getChatPetWallReboundVelocity({ x: 1_500, y: 900 }),
			upward: getChatPetWallReboundVelocity({ x: -1_000, y: -750 }),
		}, {
			impactDuration: 48,
			downward: { x: -300, y: 900 },
			upward: { x: 200, y: -750 },
		});
	});

	test('transfers pointer impact into an upward mouse bounce', () => {
		assert.deepStrictEqual({
			leftStrike: getChatPetMouseBounceVelocity({ x: 400, y: 900 }, { x: 600, y: -1_000 }, 112, 100, 48),
			centerStrike: getChatPetMouseBounceVelocity({ x: -200, y: -500 }, { x: 0, y: 500 }, 124, 100, 48),
			contact: [
				isChatPetMouseContact(100, 80, { left: 100, right: 148, top: 80, bottom: 128 }),
				isChatPetMouseContact(148, 128, { left: 100, right: 148, top: 80, bottom: 128 }),
				isChatPetMouseContact(149, 128, { left: 100, right: 148, top: 80, bottom: 128 }),
			],
			sweptCollision: [
				getChatPetMouseCollisionTime(0, 0, 100, 0, 48, 48, 50, 20),
				getChatPetMouseCollisionTime(0, 0, 100, 0, 48, 48, 50, 60),
				getChatPetMouseCollisionTime(0, 0, 100, 0, 48, 48, 200, 20),
				getChatPetMouseCollisionTime(0, 0, 100, 100, 48, 48, 20, -100),
			],
			eligibleDirection: [
				isChatPetMouseBounceEligible(-1),
				isChatPetMouseBounceEligible(0),
				isChatPetMouseBounceEligible(1),
				isChatPetMouseBounceEligible(advanceChatPetThrow(
					{ left: 0, top: 0, x: 0, y: -10 },
					10,
					{ minimumLeft: 0, maximumLeft: 100, minimumTop: -100 },
				).y),
			],
			releaseGrace: {
				duration: CHAT_PET_MOUSE_BOUNCE_RELEASE_GRACE_DURATION,
				before: isChatPetMouseBounceGracePeriodElapsed(499, 500),
				atBoundary: isChatPetMouseBounceGracePeriodElapsed(500, 500),
			},
			resultDuration: CHAT_PET_BOUNCE_RESULT_DURATION,
			confetti: {
				score: CHAT_PET_CONFETTI_SCORE,
				below: shouldCelebrateChatPetBounceScore(19),
				atThreshold: shouldCelebrateChatPetBounceScore(20),
			},
			resultDismissal: {
				idle: shouldDismissChatPetBounceResult('idle'),
				landing: shouldDismissChatPetBounceResult('splat'),
				sleep: shouldDismissChatPetBounceResult('sleep'),
				typing: shouldDismissChatPetBounceResult('typing'),
			},
		}, {
			leftStrike: { x: 630, y: -985 },
			centerStrike: { x: -130, y: -760 },
			contact: [true, true, false],
			sweptCollision: [0.02, undefined, undefined, undefined],
			eligibleDirection: [false, false, true, true],
			releaseGrace: {
				duration: 500,
				before: false,
				atBoundary: true,
			},
			resultDuration: 5_000,
			confetti: {
				score: 20,
				below: false,
				atThreshold: true,
			},
			resultDismissal: {
				idle: false,
				landing: false,
				sleep: true,
				typing: true,
			},
		});
	});

	test('squishes once per pointer contact and keeps the result until the next interaction', async () => {
		await new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => resolve()));
		// eslint-disable-next-line local/code-no-unrestricted-fake-timers -- Physics needs deterministic frames; teardown disposes the widget and drains shared RAF before restore.
		const clock = sinon.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
		const parent = mainWindow.document.createElement('div');
		parent.style.cssText = 'position:relative;width:400px;height:240px';
		const input = mainWindow.document.createElement('div');
		input.style.cssText = 'position:absolute;left:0;right:0;bottom:0;height:40px';
		parent.append(input);
		mainWindow.document.body.append(parent);
		disposables.add(toDisposable(() => parent.remove()));
		const service = disposables.add(new ChatPetService(disposables.add(new TestStorageService()), new TestTelemetryService(), new NullLogService(), editorWindowEnvironment));
		service.toggle();
		disposables.add(new ChatPetWidget(
			{
				...createPetHost(parent, input, parent),
				getPlatformTop: () => input.getBoundingClientRect().top,
			},
			undefined,
			service,
			new class extends TestAccessibilityService {
				override isMotionReduced(): boolean { return false; }
			}(),
			new class extends mock<IContextMenuService>() { }(),
			new class extends mock<ICommandService>() { }(),
			new NullLogService(),
			new class extends mock<IHostService>() {
				override readonly hasFocus = true;
				override readonly onDidChangeFocus = Event.None;
				override readonly onDidChangeActiveWindow = Event.None;
			}(),
			workbenchInstantiationService(undefined, disposables),
		));
		disposables.add(toDisposable(() => {
			// Drain the shared animation-frame queue after widget disposal, before restoring the clock.
			try {
				clock.runToFrame();
			} finally {
				clock.restore();
			}
		}));
		const button = parent.querySelector<HTMLElement>('.chat-pet-button');
		const counter = parent.querySelector<HTMLElement>('.chat-pet-bounce-counter');
		assert.ok(button);
		assert.ok(counter);
		const throwPet = () => {
			const event = new mainWindow.KeyboardEvent('keydown', { code: 'ArrowLeft', key: 'ArrowLeft', shiftKey: true, bubbles: true, cancelable: true });
			Object.defineProperty(event, 'keyCode', { value: 37 });
			button.dispatchEvent(event);
		};
		throwPet();
		const strike = () => mainWindow.document.dispatchEvent(new mainWindow.MouseEvent('pointermove', {
			clientX: button.getBoundingClientRect().left + button.getBoundingClientRect().width / 2,
			clientY: button.getBoundingClientRect().top + button.getBoundingClientRect().height / 2,
			bubbles: true,
		}));
		const moveAway = () => mainWindow.document.dispatchEvent(new mainWindow.MouseEvent('pointermove', {
			clientX: button.getBoundingClientRect().right + 100,
			clientY: button.getBoundingClientRect().bottom + 100,
			bubbles: true,
		}));
		strike();
		assert.strictEqual(counter.textContent, '');
		for (let attempt = 0; attempt < 30 && counter.textContent === ''; attempt++) {
			moveAway();
			clock.tick(20);
			strike();
		}
		strike();
		strike();
		const pointerImpact = {
			count: counter.textContent,
			impactClass: button.classList.contains('bounce-impact'),
			impactSpriteRequested: Array.from(button.querySelectorAll('img.chat-pet-spritesheet'))
				.some(image => image.getAttribute('src')?.includes('buddy-wall-impact-')),
			transform: button.style.transform,
		};
		for (let attempt = 0; attempt < 100 && (button.classList.contains('throwing') || button.classList.contains('falling')); attempt++) {
			clock.tick(20);
		}
		assert.ok(!button.classList.contains('throwing') && !button.classList.contains('falling'), 'the pet must land before checking the result timeout');
		const landed = {
			count: counter.textContent,
			hidden: counter.classList.contains('hidden'),
		};
		clock.tick(CHAT_PET_BOUNCE_RESULT_DURATION - 200);
		const beforeTimeout = {
			count: counter.textContent,
			hidden: counter.classList.contains('hidden'),
		};
		clock.tick(250);
		const timedOut = {
			count: counter.textContent,
			hidden: counter.classList.contains('hidden'),
		};
		throwPet();
		const bounceEvent = new mainWindow.KeyboardEvent('keydown', { code: 'Enter', key: 'Enter', bubbles: true, cancelable: true });
		Object.defineProperty(bounceEvent, 'keyCode', { value: 13 });
		button.dispatchEvent(bounceEvent);
		for (let attempt = 0; attempt < 100 && (button.classList.contains('throwing') || button.classList.contains('falling')); attempt++) {
			clock.tick(20);
		}
		button.click();
		const dismissed = {
			count: counter.textContent,
			hidden: counter.classList.contains('hidden'),
		};
		service.toggle();

		assert.deepStrictEqual({
			pointerImpact,
			landed,
			beforeTimeout,
			timedOut,
			dismissed,
		}, {
			pointerImpact: {
				count: '1',
				impactClass: true,
				impactSpriteRequested: true,
				transform: '',
			},
			landed: {
				count: '1',
				hidden: false,
			},
			beforeTimeout: {
				count: '1',
				hidden: false,
			},
			timedOut: {
				count: '',
				hidden: true,
			},
			dismissed: {
				count: '',
				hidden: true,
			},
		});
	});

	test('squishes once for an airborne keyboard bounce', () => {
		const parent = mainWindow.document.createElement('div');
		parent.style.cssText = 'position:relative;width:400px;height:240px';
		const input = mainWindow.document.createElement('div');
		input.style.cssText = 'position:absolute;left:0;right:0;bottom:0;height:40px';
		parent.append(input);
		mainWindow.document.body.append(parent);
		disposables.add(toDisposable(() => parent.remove()));
		const service = disposables.add(new ChatPetService(disposables.add(new TestStorageService()), new TestTelemetryService(), new NullLogService(), editorWindowEnvironment));
		service.toggle();
		disposables.add(new ChatPetWidget(
			{
				...createPetHost(parent, input, parent),
				getPlatformTop: () => input.getBoundingClientRect().top,
			},
			undefined,
			service,
			new class extends TestAccessibilityService {
				override isMotionReduced(): boolean { return false; }
			}(),
			new class extends mock<IContextMenuService>() { }(),
			new class extends mock<ICommandService>() { }(),
			new NullLogService(),
			new class extends mock<IHostService>() {
				override readonly hasFocus = true;
				override readonly onDidChangeFocus = Event.None;
				override readonly onDidChangeActiveWindow = Event.None;
			}(),
			workbenchInstantiationService(undefined, disposables),
		));
		const button = parent.querySelector<HTMLElement>('.chat-pet-button');
		const counter = parent.querySelector<HTMLElement>('.chat-pet-bounce-counter');
		assert.ok(button);
		assert.ok(counter);
		const throwEvent = new mainWindow.KeyboardEvent('keydown', { code: 'ArrowLeft', key: 'ArrowLeft', shiftKey: true, bubbles: true, cancelable: true });
		Object.defineProperty(throwEvent, 'keyCode', { value: 37 });
		button.dispatchEvent(throwEvent);
		const bounceEvent = new mainWindow.KeyboardEvent('keydown', { code: 'Enter', key: 'Enter', bubbles: true, cancelable: true });
		Object.defineProperty(bounceEvent, 'keyCode', { value: 13 });
		button.dispatchEvent(bounceEvent);
		button.dispatchEvent(bounceEvent);

		assert.deepStrictEqual({
			count: counter.textContent,
			hidden: counter.classList.contains('hidden'),
			ariaHidden: counter.getAttribute('aria-hidden'),
			impactClass: button.classList.contains('bounce-impact'),
			impactSpriteRequested: Array.from(button.querySelectorAll('img.chat-pet-spritesheet'))
				.some(image => image.getAttribute('src')?.includes('buddy-wall-impact-')),
		}, {
			count: '1',
			hidden: false,
			ariaHidden: 'true',
			impactClass: true,
			impactSpriteRequested: true,
		});
	});

	test('smoothly rights throws through the apex', () => {
		assert.deepStrictEqual([
			getChatPetThrowRotation(45, 20, -500, 16),
			getChatPetThrowRotation(45, 20, -225, 16),
			getChatPetThrowRotation(330, 20, 100, 16),
			getChatPetThrowRotation(-330, -20, 100, 16),
			getChatPetThrowRotation(358, 20, 100, 16),
			getChatPetThrowRotation(90, -20, 100, 16),
		].map(rotation => Math.round(rotation * 100) / 100), [
			58,
			57.26,
			341.52,
			-341.52,
			360,
			78.48,
		]);
	});

	for (const direction of [-1, 1]) {
		test(`throws still spin in flight without an extra landing rotation (${direction < 0 ? 'left' : 'right'})`, async () => {
			const { root, firstParent, button, service, widget } = createHostTransitionHarness(false);
			service.toggle();
			root.style.width = '1800px';
			root.style.height = '1000px';
			firstParent.style.cssText = 'position:absolute;left:40px;top:600px;width:1700px;height:80px';
			service.setHorizontalPosition(direction < 0 ? 0.75 : 0.25);
			service.toggle();
			button.classList.remove('entering');
			await waitForPetAnimation(() => button.dataset.state === 'idle');
			await new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => resolve()));
			sinon.stub(button, 'setPointerCapture').throws(new Error('Synthetic pointer events do not establish pointer capture'));
			// eslint-disable-next-line local/code-no-unrestricted-fake-timers -- Frame-by-frame spin assertions; finally disposes the widget and drains shared RAF before restore.
			const clock = sinon.useFakeTimers({ toFake: ['performance', 'requestAnimationFrame', 'cancelAnimationFrame'] });
			try {
				const bounds = button.getBoundingClientRect();
				const startX = bounds.left + bounds.width / 2;
				const startY = bounds.top + bounds.height / 2;
				button.dispatchEvent(new mainWindow.PointerEvent('pointerdown', {
					clientX: startX, clientY: startY,
					button: 0, buttons: 1, pointerId: 1, bubbles: true,
				}));
				// A timed flick gives every renderer the same complete spin before the landing.
				clock.tick(20);
				button.dispatchEvent(new mainWindow.PointerEvent('pointermove', {
					clientX: startX + direction * 20, clientY: startY - 15,
					buttons: 1, pointerId: 1, bubbles: true,
				}));
				button.dispatchEvent(new mainWindow.PointerEvent('pointerup', {
					clientX: startX + direction * 20, clientY: startY - 15,
					button: 0, buttons: 0, pointerId: 1, bubbles: true,
				}));
				let maximumSpin = 0;
				let lastAirborneRotation = 0;
				let visiblySpinning = false;
				for (let frame = 0; button.classList.contains('throwing') && frame < 180; frame++) {
					clock.runToFrame();
					if (button.classList.contains('throwing')) {
						lastAirborneRotation = Number.parseFloat(button.style.transform.slice('rotate('.length));
						maximumSpin = Math.max(maximumSpin, Math.abs(lastAirborneRotation));
						const matrix = new mainWindow.DOMMatrix(mainWindow.getComputedStyle(button).transform);
						visiblySpinning ||= Math.abs(matrix.b) > 0.5;
					}
				}
				const landed = !button.classList.contains('throwing');
				const landingRotation = button.getAnimations().some(animation => animation.effect instanceof mainWindow.KeyframeEffect
					&& animation.effect.getKeyframes().some(frame => frame.transform !== undefined));
				const landingTransform = mainWindow.getComputedStyle(button).transform;
				await waitForPetAnimation(() => button.dataset.state === 'splat');
				assert.deepStrictEqual({
					maximumSpin,
					visiblySpinning,
					direction: Math.sign(lastAirborneRotation),
					landed,
					landingRotation,
					landingTransform,
					landingBottom: button.getBoundingClientRect().bottom,
				}, {
					maximumSpin: 360, visiblySpinning: true, direction, landed: true, landingRotation: false, landingTransform: 'none',
					landingBottom: firstParent.getBoundingClientRect().top,
				});
			} finally {
				widget.dispose();
				try {
					clock.runToFrame();
				} finally {
					clock.restore();
				}
			}
		});
	}

	test('clears whole-turn rotation before restoring normal landing transitions', () => {
		const { button, setReducedMotion } = createHostTransitionHarness(false);
		const throwEvent = new mainWindow.KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', shiftKey: true, bubbles: true, cancelable: true });
		Object.defineProperty(throwEvent, 'keyCode', { value: 39 });
		button.dispatchEvent(throwEvent);
		button.style.transform = `rotate(${getChatPetThrowRotation(358, 20, 100, 16)}deg)`;
		const uprightTransform = mainWindow.getComputedStyle(button).transform;
		setReducedMotion(true);
		assert.deepStrictEqual({
			uprightTransform,
			airborne: button.classList.contains('throwing'),
			landingRotation: button.getAnimations().some(animation => animation.effect instanceof mainWindow.KeyframeEffect
				&& animation.effect.getKeyframes().some(frame => frame.transform !== undefined)),
		}, { uprightTransform: 'matrix(1, 0, 0, 1, 0, 0)', airborne: false, landingRotation: false });
	});

	test('advances wall throws through gravity and bounded collisions', () => {
		const bounds = { minimumLeft: 0, maximumLeft: 80, minimumTop: 0 };
		const frames = [
			advanceChatPetThrow({ left: 10, top: 100, x: 500, y: -100 }, 20, bounds),
			advanceChatPetThrow({ left: 70, top: 100, x: 1_000, y: 0 }, 20, bounds),
			advanceChatPetThrow({ left: 10, top: 1, x: 0, y: -200 }, 10, bounds),
			advanceChatPetThrow({ left: 0, top: 100, x: 1_000, y: 0 }, 20, { minimumLeft: 0, maximumLeft: 0, minimumTop: 0 }),
		].map(frame => ({
			...frame,
			left: Math.round(frame.left * 100) / 100,
			top: Math.round(frame.top * 100) / 100,
			y: Math.round(frame.y * 100) / 100,
		}));

		assert.deepStrictEqual(frames, [
			{ left: 20, top: 98.36, x: 500, y: -64, wall: undefined },
			{ left: 80, top: 100.09, x: 1_000, y: 18, wall: 'right' },
			{ left: 10, top: 0, x: 0, y: 36.4, wall: undefined },
			{ left: 0, top: 100.36, x: 0, y: 36, wall: undefined },
		]);
	});

	test('keeps gravity finite when a throw starts just outside a wall', () => {
		const bounds = { minimumLeft: 0, maximumLeft: 80, minimumTop: 0 };
		assert.deepStrictEqual([
			advanceChatPetThrow({ left: -0.001, top: 100, x: 0, y: 0 }, 16, bounds),
			advanceChatPetThrow({ left: 80.001, top: 100, x: 0, y: 0 }, 16, bounds),
			advanceChatPetThrow({ left: -0.001, top: 100, x: -500, y: 0 }, 0, bounds),
			advanceChatPetThrow({ left: 80.001, top: 100, x: 500, y: 0 }, 0, bounds),
		], [
			{ left: 0, top: 100.2304, x: 0, y: 28.8, wall: undefined },
			{ left: 80, top: 100.2304, x: 0, y: 28.8, wall: undefined },
			{ left: 0, top: 100, x: -500, y: 0, wall: undefined },
			{ left: 80, top: 100, x: 500, y: 0, wall: undefined },
		]);
	});

	test('settles throws that exceed their bounds or maximum duration', () => {
		assert.deepStrictEqual([
			shouldSettleChatPetThrow(0, 3_999, 100, 200, 400),
			shouldSettleChatPetThrow(0, 4_000, 100, -200, 400),
			shouldSettleChatPetThrow(0, 100, 401, -1, 400),
			shouldSettleChatPetThrow(0, 100, 401, 0, 400),
		], [
			false,
			true,
			false,
			true,
		]);
	});

	test('lands a throw at the first platform or floor crossing', () => {
		const platform = { left: 0, right: 100, top: 148 };
		assert.deepStrictEqual([
			getChatPetThrowLanding(10, 80, 30, 120, 48, 48, [platform], 400),
			getChatPetThrowLanding(80, 80, 120, 120, 48, 48, [platform], 400),
			getChatPetThrowLanding(120, 360, 140, 420, 48, 48, [platform], 400),
			getChatPetThrowLanding(10, 120, 30, 80, 48, 48, [platform], 400),
		], [
			{ left: 20, top: 100, platform },
			undefined,
			{ left: 133.33333333333334, top: 400, platform: undefined },
			undefined,
		]);
	});

	test('lands on the input only when dropped above its horizontal span', () => {
		const input = { left: 40, right: 200, top: 200 };
		const raised = { left: 40, right: 200, top: 120 };
		assert.deepStrictEqual([
			getChatPetFallTarget(50, 20, 48, 48, [input], 400),
			getChatPetFallTarget(0, 20, 48, 48, [input], 400),
			getChatPetFallTarget(50, 152, 48, 48, [input], 400),
			getChatPetFallTarget(50, 190, 48, 48, [input], 400),
			getChatPetFallTarget(50, 151.5, 48, 48, [input], 400),
			getChatPetFallTarget(50, 152.5, 48, 48, [input], 400),
			getChatPetFallTarget(50, 220, 48, 48, [input], 400),
			getChatPetFallTarget(50, 100, 48, 48, [raised, input], 400),
			getChatPetFallTarget(50, 160, 48, 48, [raised, input], 400),
		], [
			{ left: 50, top: 152, platform: input },
			{ left: 0, top: 352, platform: undefined },
			{ left: 50, top: 152, platform: input },
			{ left: 50, top: 352, platform: undefined },
			{ left: 50, top: 152, platform: input },
			{ left: 50, top: 352, platform: undefined },
			{ left: 50, top: 352, platform: undefined },
			{ left: 50, top: 152, platform: input },
			{ left: 50, top: 352, platform: undefined },
		]);
	});

	test('tests every crossed surface and preserves the first actual collision', () => {
		const heading = { left: 80, right: 220, top: 100 };
		const row = { left: 40, right: 260, top: 180 };
		const input = { left: 0, right: 400, top: 220 };
		const narrow = { left: 120, right: 128, top: 98 };
		const platforms = [input, heading, row];
		assert.deepStrictEqual({
			aboveHeading: getChatPetThrowLanding(136, 10, 136, 200, 48, 48, platforms, 400),
			belowHeading: getChatPetThrowLanding(136, 60, 136, 200, 48, 48, platforms, 400),
			belowRow: getChatPetThrowLanding(136, 140, 136, 200, 48, 48, platforms, 400),
			upward: getChatPetThrowLanding(136, 200, 136, 10, 48, 48, platforms, 400),
			betweenEndpoints: getChatPetThrowLanding(0, 0, 200, 100, 48, 48, [narrow], 400),
		}, {
			aboveHeading: { left: 136, top: 52, platform: heading },
			belowHeading: { left: 136, top: 132, platform: row },
			belowRow: { left: 136, top: 172, platform: input },
			upward: undefined,
			betweenEndpoints: { left: 100, top: 50, platform: narrow },
		});
	});

	test('caps propeller-assisted descent at a steady speed', () => {
		const bounds = { minimumLeft: 0, maximumLeft: 100, minimumTop: 0 };
		const motion = { left: 0, top: 0, x: 0, y: 0 };
		const propellerSpeed = getChatPetThrowMaximumFallSpeed(true)!;
		const firstStep = advanceChatPetThrow(motion, 100, bounds, propellerSpeed);
		const secondStep = advanceChatPetThrow({ ...motion, top: firstStep.top, y: firstStep.y }, 100, bounds, propellerSpeed);
		assert.deepStrictEqual({
			maximumFallSpeed: [getChatPetThrowMaximumFallSpeed(false), propellerSpeed],
			fall: [
				Math.round(advanceChatPetThrow(motion, 100, bounds).top * 100) / 100,
				Math.round(firstStep.top * 100) / 100,
				Math.round(secondStep.top * 100) / 100,
				Math.round((secondStep.top - firstStep.top) * 100) / 100,
			],
			duration: [getChatPetFallDuration(100), getChatPetFallDuration(100, true), getChatPetFallDuration(400, true)],
			propellerBounds: [
				getChatPetPropellerBounds('idle', 0),
				getChatPetPropellerBounds('sleep', 3),
				getChatPetPropellerBounds('love', 0),
			],
		}, {
			maximumFallSpeed: [undefined, 160],
			fall: [9, 8.89, 24.89, 16],
			duration: [200, 625, 2_500],
			propellerBounds: [
				{ x: 0, y: 8, width: 96, height: 8 },
				{ x: 0, y: 12, width: 96, height: 8 },
				undefined,
			],
		});
	});

	test('scales fall duration with distance within motion bounds', () => {
		assert.deepStrictEqual([
			getChatPetFallDuration(0),
			getChatPetFallDuration(100),
			getChatPetFallDuration(400),
			getChatPetFallDuration(1_225),
		], [
			180,
			200,
			400,
			700,
		]);
	});

	test('adapts vertical alignment to the input stack', () => {
		assert.deepStrictEqual([
			getChatPetVerticalOffset(100, 98),
			getChatPetVerticalOffset(100, 108),
			getChatPetVerticalOffset(100, 112),
			getChatPetVerticalOffset(100, 160),
		], [
			0,
			8,
			10,
			10,
		]);
	});

	test('uses substantive input surfaces as the platform', () => {
		assert.deepStrictEqual([
			getChatPetPlatformTop(100, 160),
			getChatPetPlatformTop(100, 160, 80),
			getChatPetPlatformTop(100, 160, 120),
			getChatPetPlatformTop(100, 160, 158),
			getChatPetPlatformTop(100, 160, 170),
		], [
			110,
			80,
			120,
			158,
			110,
		]);
	});

	test('resolves pill edges at the swept landing position in both directions', () => {
		const platform = { left: 50, right: 150, top: -10 };
		const getLanding = (previousLeft: number, left: number) => {
			return getChatPetThrowLanding(previousLeft, -70, left, -46, 48, 48, [platform], 300);
		};

		assert.deepStrictEqual([
			getLanding(20, 28),
			getLanding(40, 20),
			getLanding(132, 124),
			getLanding(110, 132),
		], [
			undefined,
			{ left: 30, top: -58, platform },
			undefined,
			{ left: 121, top: -58, platform },
		]);
	});

	test('stands on the topmost surface showing above the input', () => {
		const container = mainWindow.document.createElement('div');
		container.style.cssText = 'position:absolute;top:100px;left:0;width:200px';
		// Offset above the host, so it would win if the walk did not skip it.
		const overlay = mainWindow.document.createElement('div');
		overlay.className = CHAT_PET_OVERLAY_CLASS;
		overlay.style.cssText = 'position:absolute;top:-10px;left:0;width:200px;height:20px';
		const emptySlot = mainWindow.document.createElement('div');
		emptySlot.style.display = 'none';
		const notice = mainWindow.document.createElement('div');
		notice.style.height = '30px';
		const inputWrapper = mainWindow.document.createElement('div');
		inputWrapper.style.paddingTop = '6px';
		const input = mainWindow.document.createElement('div');
		input.style.height = '40px';
		inputWrapper.append(input);
		container.append(overlay, emptySlot, notice, inputWrapper);
		mainWindow.document.body.append(container);
		disposables.add(toDisposable(() => container.remove()));

		const containerTop = container.getBoundingClientRect().top;
		const dockedNotice = getChatPetStackPlatformTop(container, input) - containerTop;
		const skippingLeadingContent = getChatPetStackPlatformTop(container, input, notice) - containerTop;
		notice.style.display = 'none';
		const noticeStoodDown = getChatPetStackPlatformTop(container, input) - containerTop;

		assert.deepStrictEqual({ dockedNotice, skippingLeadingContent, noticeStoodDown }, {
			dockedNotice: 0,
			skippingLeadingContent: 36,
			noticeStoodDown: 6,
		});
	});

	test('climbs the nearest default surface above the pet only when nothing lies below', () => {
		const stack = { left: 0, right: 400, top: 200, isDefault: true };
		const perch = { left: 0, right: 400, top: 100, isDefault: true };
		const pill = { left: 100, right: 160, top: 170 };
		const aside = { left: 300, right: 400, top: 150, isDefault: true };

		assert.deepStrictEqual({
			buriedUnderStack: getChatPetRaisedPlatform([perch, stack, pill], 130, 260),
			surfaceAtFeet: getChatPetRaisedPlatform([perch, stack], 130, 200),
			surfaceBelow: getChatPetRaisedPlatform([perch, stack], 130, 170),
			onlyPillAbove: getChatPetRaisedPlatform([pill], 130, 260),
			surfaceAside: getChatPetRaisedPlatform([aside], 130, 260),
		}, {
			buriedUnderStack: stack,
			surfaceAtFeet: stack,
			surfaceBelow: undefined,
			onlyPillAbove: undefined,
			surfaceAside: undefined,
		});
	});

	test('uses only the bounded horizontal platform under the pet', () => {
		const pillBounds = [
			{ left: 10, right: 50, top: 120, width: 40, height: 22 },
			{ left: 56, right: 96, top: 118, width: 40, height: 24 },
			{ left: 104, right: 144, top: 116, width: 0, height: 24 },
		];
		assert.deepStrictEqual([
			getChatPetHorizontalPlatformTop(9, pillBounds),
			getChatPetHorizontalPlatformTop(10, pillBounds),
			getChatPetHorizontalPlatformTop(50, pillBounds),
			getChatPetHorizontalPlatformTop(53, pillBounds),
			getChatPetHorizontalPlatformTop(75, pillBounds),
			getChatPetHorizontalPlatformTop(120, pillBounds),
		], [
			undefined,
			120,
			120,
			undefined,
			118,
			undefined,
		]);
	});

	test('moves only the rendering speech bubble before it crosses the input edge', () => {
		assert.deepStrictEqual([
			shouldPlaceChatPetSpeechBubbleLeft('rendering', 980, 1000),
			shouldPlaceChatPetSpeechBubbleLeft('rendering', 981, 1000),
			shouldPlaceChatPetSpeechBubbleLeft('yapping', 981, 1000),
			shouldPlaceChatPetSpeechBubbleLeft('yappingMouthOpen', 981, 1000),
		], [
			false,
			true,
			false,
			false,
		]);
	});

	test('keeps the rendering dots appearing from left to right when the speech bubble is placed on the left', async () => {
		const { widget, firstHost, firstParent, button, layout } = createHostTransitionHarness(true, 'teleport', undefined, undefined, undefined, false,
			service => service.setHorizontalPosition({ edge: 'left', inset: 352 }));
		const bubble = button.querySelector<HTMLElement>('.chat-pet-speech-bubble')!;
		const canvas = bubble.querySelector<HTMLCanvasElement>('canvas')!;
		const readback = mainWindow.document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
		const readPlacement = () => {
			readback.drawImage(canvas, 0, 0);
			const { data } = readback.getImageData(56, 40, 24, 1);
			return {
				left: button.classList.contains('speech-bubble-left'),
				dots: Array.from({ length: 12 }, (_, index) => data[index * 8 + 2] < 128 ? '#' : '-').join(''),
			};
		};
		widget.setHost({
			...firstHost,
			model: constObservable(new class extends mock<IChatModel>() {
				override readonly hasActiveRequest = constObservable(true);
				override readonly lastRequestObs = constObservable(undefined);
			}()),
		});
		await waitForPetAnimation(() => !bubble.classList.contains('hidden'));
		await whenSpriteLoaded(bubble.querySelector<HTMLImageElement>('img')!);
		const besideInputEdge = readPlacement();
		firstParent.style.width = '600px';
		layout();

		assert.deepStrictEqual({ besideInputEdge, awayFromInputEdge: readPlacement() }, {
			// The left bubble is mirrored on screen, so its first dot is drawn at the opposite end of the canvas.
			besideInputEdge: { left: true, dots: '--------##--' },
			awayFromInputEdge: { left: false, dots: '--##--------' },
		});
	});

	test('keeps wide sprites within the input without changing direction', () => {
		assert.deepStrictEqual([
			getChatPetWideSpriteHorizontalOffset('sleep', 'right', 932, 980, 0, 1000),
			getChatPetWideSpriteHorizontalOffset('waking', 'left', 20, 68, 0, 1000),
			getChatPetWideSpriteHorizontalOffset('typing', 'right', 915, 963, 0, 1000),
			getChatPetWideSpriteHorizontalOffset('typing', 'right', 917, 965, 0, 1000),
			getChatPetWideSpriteHorizontalOffset('buttonPress', 'right', 921, 969, 0, 1000),
			getChatPetWideSpriteHorizontalOffset('sing', 'right', 919, 967, 0, 1000),
			getChatPetWideSpriteHorizontalOffset('typing', 'left', 37, 85, 0, 1000),
			getChatPetWideSpriteHorizontalOffset('typing', 'left', 35, 83, 0, 1000),
			getChatPetWideSpriteHorizontalOffset('typing', 'right', 882, 978, 0, 1048, 2),
			getChatPetWideSpriteHorizontalOffset('idle', 'right', 952, 1000, 0, 1000),
		], [
			0,
			0,
			0,
			-1,
			-1,
			-1,
			0,
			1,
			-1,
			0,
		]);
	});

	test('applies wide sprite correction to body, eyes, and eye accessory together', () => {
		const layers = [
			mainWindow.document.createElement('div'),
			mainWindow.document.createElement('div'),
			mainWindow.document.createElement('div'),
		];
		setChatPetWideLayerOffset(-36, layers);
		const shifted = layers.map(layer => layer.style.translate);
		setChatPetWideLayerOffset(0, layers);

		assert.deepStrictEqual({
			shifted,
			reset: layers.map(layer => layer.style.translate),
		}, {
			shifted: ['-36px', '-36px', '-36px'],
			reset: ['', '', ''],
		});
	});

});
