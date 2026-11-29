/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/chatPet.css';
import { BroadcastDataChannel } from '../../../../../base/browser/broadcast.js';
import * as dom from '../../../../../base/browser/dom.js';
import { GlobalPointerMoveMonitor } from '../../../../../base/browser/globalPointerMoveMonitor.js';
import { StandardKeyboardEvent } from '../../../../../base/browser/keyboardEvent.js';
import { StandardMouseEvent } from '../../../../../base/browser/mouseEvent.js';
import { triggerConfettiAnimation } from '../../../../../base/browser/ui/animations/animations.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { status } from '../../../../../base/browser/ui/aria/aria.js';
import { Action, IAction, Separator } from '../../../../../base/common/actions.js';
import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { KeyCode, KeyMod } from '../../../../../base/common/keyCodes.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { FileAccess } from '../../../../../base/common/network.js';
import { autorun, derived, IObservable, ISettableObservable, observableFromEvent, observableSignalFromEvent, observableValue, transaction } from '../../../../../base/common/observable.js';
import { localize } from '../../../../../nls.js';
import { IAccessibilityService } from '../../../../../platform/accessibility/common/accessibility.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IHostService } from '../../../../services/host/browser/host.js';
import { ChatPetJumpGameModel } from '../../common/chatPetJumpGame.js';
import { IChatModel } from '../../common/model/chatModel.js';
import { getSubagentIsActive, IChatToolInvocation } from '../../common/chatService/chatService.js';
import { CHAT_PET_OPEN_ACHIEVEMENTS_COMMAND_ID, ChatPetAccessoryId, getChatPetAccessory, getChatPetAchievement } from '../chatPetAchievements.js';
import { CHAT_PET_DEFAULT_SCALE, ChatPetHorizontalAnchor, ChatPetHorizontalPosition, ChatPetVariant, IChatPetService } from '../chatPetService.js';
import { CHAT_PET_CHANGE_COLOR_COMMAND_ID, ChatPetColor, getChatPetBodyColor, getChatPetColoredSprite, getChatPetColorVariant, getChatPetEyeColor, setChatPetImageSource } from '../chatPetColors.js';
import { drawChatPetComposite, drawChatPetEyeAccessory, drawChatPetPropeller, getChatPetAccessoryImageSource, getChatPetPropellerBounds, hasChatPetAccessoryImageDimensions, hasChatPetBodyImageDimensions, IChatPetAccessoryImageSource, IChatPetFixedOrientationDecoration } from './chatPetAccessoryRenderer.js';
import { getChatPetAccessoryRigFrame, getChatPetReducedMotionRigFrame } from './chatPetAccessoryRig.js';
import { isImageGenerationToolInProgress } from './chatContentParts/toolInvocationParts/chatToolPartUtilities.js';
import { ChatPetJumpGame, ChatPetJumpGameRetry } from './chatPetJumpGame.js';

export type ChatPetState = 'idle' | 'sleep' | 'waking' | 'typing' | 'rendering' | 'painting' | 'achievementUnlocked' | 'buttonPress' | 'complete' | 'love' | 'clapping' | 'jump' | 'cool' | 'yapping' | 'yappingMouthOpen' | 'sing' | 'speechless' | 'worry' | 'dizzy' | 'falling' | 'wallImpact' | 'splat';
export type ChatPetClickInteraction = Extract<ChatPetState, 'buttonPress' | 'complete' | 'love' | 'cool' | 'yapping' | 'sing' | 'speechless' | 'worry'>;

export interface IChatPetPlatformOccupation {
	readonly centerX: number;
	readonly top: number;
	readonly width: number;
}

/** Viewport-space top edge of a visible collision surface. */
export interface IChatPetPlatform {
	readonly left: number;
	readonly right: number;
	readonly top: number;
	readonly element?: HTMLElement;
	readonly isDefault?: boolean;
	readonly supportsJumpGame?: boolean;
}

export interface IChatPetWidgetHost {
	readonly parent: HTMLElement;
	readonly dragBounds: HTMLElement;
	readonly movementBounds: HTMLElement;
	/** Animation when arriving from a host with a different transition. Unset hosts move instantly. */
	readonly transition?: 'fall' | 'teleport';
	readonly model: IObservable<IChatModel | undefined>;
	readonly hasInput: IObservable<boolean>;
	readonly inputChanged: (listener: () => void) => IDisposable;
	readonly getPlatformTop: (petCenterX: number | undefined) => number | undefined;
	/** Includes lower surfaces so a fall from below a raised platform can hit them. */
	readonly getPlatforms?: () => readonly IChatPetPlatform[];
	readonly onDidChangePlatform: Event<void>;
	readonly setPlatformOccupation?: (occupation: IChatPetPlatformOccupation | undefined) => void;
}

interface ChatPetHostPosition {
	readonly left: number;
	readonly top: number;
	readonly transition: IChatPetWidgetHost['transition'];
}

interface ChatPetHostTransition {
	readonly source: ChatPetHostPosition;
	readonly phase: 'pending' | 'startingFall' | 'falling' | 'despawning' | 'respawning';
}

/** The layer the pet is positioned in, spanning its host. */
export const CHAT_PET_OVERLAY_CLASS = 'chat-pet-overlay';

export const CHAT_PET_IDLE_SLEEP_DELAY = 20_000;
export const CHAT_PET_CONFIRMATION_ATTENTION_DURATION = 2_000;
export const CHAT_PET_ACHIEVEMENT_UNLOCKED_DURATION = 10_000;
export const CHAT_PET_ICON_TRANSFORMATION_CHANCE = 1 / 100;
export const CHAT_PET_YAPPING_CHANCE = 1 / 100;
export const CHAT_PET_WALL_IMPACT_DURATION = 48;
export const CHAT_PET_MOUSE_BOUNCE_RELEASE_GRACE_DURATION = 500;
export const CHAT_PET_BOUNCE_RESULT_DURATION = 5_000;
export const CHAT_PET_CONFETTI_SCORE = 20;
export const CHAT_PET_WINDOW_OWNERSHIP_CHANNEL = 'vscode-chat-pet-window-ownership';
const TRANSIENT_STATE_DURATION = 2_000;
const COMPLETE_STATE_DURATION = 960;
const BUTTON_PRESS_STATE_DURATION = 2_850;
const SPLAT_STATE_DURATION = 520;
const JUMP_STATE_DURATION = 600;
const LOVE_STATE_DURATION = 2_940;
const COOL_STATE_DURATION = 3_000;
const SING_STATE_DURATION = 2_880;
const SPEECHLESS_STATE_DURATION = 2_720;
const WORRY_STATE_DURATION = 2_400;
const DIZZY_STATE_DURATION = 2_200;
const WAKE_STATE_DURATION = 880;
const DIZZY_DIRECTION_CHANGE_COUNT = 8;
const DIZZY_DIRECTION_CHANGE_MAX_INTERVAL = 600;
const RESPAWN_EFFECT_DURATION = 800;
const RESPAWN_EFFECT_REDUCED_MOTION_DURATION = 400;
const DRAG_THRESHOLD = 2;
const HOP_DISTANCE = 24;
const HOP_APEX_DELAY = 300;
const HOP_REST_DELAY = 90;
const HOP_HOLD_GRACE = 350;
const HOP_IDLE_DEBOUNCE = 900;
const BLINK_MIN_DELAY = 1_400;
const BLINK_MAX_DELAY = 3_400;
const POSITION_EPSILON = 0.5;
const SURFACE_JUMP_DISTANCE_PROPERTY = '--chat-pet-surface-jump-distance';
const SURFACE_JUMP_LANDING_PROPERTY = '--chat-pet-surface-jump-landing';
const THROW_VELOCITY_SAMPLE_DURATION = 100;
const POINTER_VELOCITY_SAMPLE_LIMIT = 8;
const THROW_RELEASE_GRACE_DURATION = 80;
const THROW_MIN_VELOCITY = 650;
const THROW_MAX_VELOCITY = 2_400;
const THROW_KEYBOARD_HORIZONTAL_VELOCITY = 1_400;
const THROW_KEYBOARD_UPWARD_VELOCITY = 420;
const THROW_GRAVITY = 1_800;
const PROPELLER_FALL_SPEED = 160;
const THROW_MAX_FRAME_DURATION = 32;
const THROW_MAX_DURATION = 4_000;
const THROW_WALL_RESTITUTION = 0.2;
const THROW_CEILING_RESTITUTION = 0.2;
const THROW_ROTATION_PER_PIXEL = 0.65;
const THROW_SELF_RIGHTING_START_VELOCITY = -450;
const THROW_SELF_RIGHTING_SPEED = 720;
const MOUSE_BOUNCE_MIN_UPWARD_VELOCITY = 760;
const MOUSE_BOUNCE_MAX_UPWARD_VELOCITY = 1_800;
const MOUSE_BOUNCE_VERTICAL_RESTITUTION = 0.65;
const MOUSE_BOUNCE_UPWARD_TRANSFER = 0.4;
const MOUSE_BOUNCE_HORIZONTAL_RETENTION = 0.65;
const MOUSE_BOUNCE_HORIZONTAL_TRANSFER = 0.35;
const MOUSE_BOUNCE_EDGE_KICK = 320;
const MOUSE_BOUNCE_MAX_HORIZONTAL_VELOCITY = 1_800;
const CHAT_PET_DISPLAY_SIZE = 48;
const CHAT_PET_SOURCE_SIZE = 96;
const CHAT_PET_SLEEP_SOURCE_WIDTH = 120;
const CHAT_PET_TYPING_SOURCE_WIDTH = 168;
const CHAT_PET_PAINTING_SOURCE_WIDTH = 192;
const CHAT_PET_BUTTON_PRESS_SOURCE_WIDTH = 160;
const CHAT_PET_SING_SOURCE_WIDTH = 164;
const CHAT_PET_SING_SOURCE_HEIGHT = 124;
const CHAT_PET_DIZZY_SOURCE_HEIGHT = 128;
const CHAT_PET_MAX_VERTICAL_OFFSET = 10;
const CHAT_PET_DEFAULT_RIGHT_INSET = 32;
const CHAT_PET_MIN_SCALE = 0.4;
const CHAT_PET_SCALE_STEP = 0.2;
const CHAT_PET_SPEECH_BUBBLE_RIGHT_OVERHANG = 20;
/** Source bounds `[left, top, right, bottom]` of the dots, which are horizontally centered in the speech bubble. */
const CHAT_PET_SPEECH_BUBBLE_DOTS_BOUNDS = [60, 40, 76, 44] as const;
const CHAT_PET_SLEEP_RIGHT_OVERHANG = (CHAT_PET_SLEEP_SOURCE_WIDTH - CHAT_PET_SOURCE_SIZE) / 2;
const CHAT_PET_TYPING_RIGHT_OVERHANG = (CHAT_PET_TYPING_SOURCE_WIDTH - CHAT_PET_SOURCE_SIZE) / 2;
const CHAT_PET_PAINTING_RIGHT_OVERHANG = (CHAT_PET_PAINTING_SOURCE_WIDTH - CHAT_PET_SOURCE_SIZE) / 2;
const CHAT_PET_BUTTON_PRESS_RIGHT_OVERHANG = (CHAT_PET_BUTTON_PRESS_SOURCE_WIDTH - CHAT_PET_SOURCE_SIZE) / 2;
const CHAT_PET_SING_RIGHT_OVERHANG = (CHAT_PET_SING_SOURCE_WIDTH - CHAT_PET_SOURCE_SIZE) / 2;

const IDLE_FRAME_DURATIONS = Array.from({ length: 50 }, () => 40);
const IDLE_ANIMATION_FRAME_INDICES = [0, 20];
const IDLE_ANIMATION_FRAME_DURATIONS = IDLE_ANIMATION_FRAME_INDICES.map((frameIndex, index) =>
	IDLE_FRAME_DURATIONS.slice(frameIndex, IDLE_ANIMATION_FRAME_INDICES[index + 1]).reduce((total, duration) => total + duration, 0));
const SLEEP_FRAME_DURATIONS = Array.from({ length: 8 }, () => 300);
const WAKE_FRAME_DURATIONS = [160, 100, 80, 90, 90, 90, 100, 170];
const TYPING_FRAME_DURATIONS = [320, 480];
const PAINTING_FRAME_DURATIONS = [240, 160, 180, 220, 180, 160, 240, 320];
const BUTTON_PRESS_FRAME_DURATIONS = [500, 300, 350, 250, 450, 1_000];
const FALLING_FRAME_DURATIONS = [120, 80, 80, 120, 80, 80];
const JUMP_FRAME_DURATIONS = [70, 80, 90, 160, 100, 100];
const SPLAT_FRAME_DURATIONS = [120, 100, 100, 200];
const RESPAWN_FRAME_DURATIONS = [120, 100, 120, 240, 100, 120];
const SPEECH_FRAME_DURATIONS = [220, 220, 220, 100, 160, 180];
const CLAPPING_FRAME_DURATIONS = [80, 40, 40, 40, 80, 40, 40, 40, 40, 80, 40, 40, 80];
const LOVE_FRAME_DURATIONS = [200, 200, 380, 100, 80, 1_980];
const COOL_FRAME_DURATIONS = [600, 120, 120, 120, 160, 80, 80, 80, 1_640];
const SING_FRAME_DURATIONS = [180, 180, 180, 180];
const SPEECHLESS_FRAME_DURATIONS = [400, 120, 1_000, 120, 1_080];
const WORRY_FRAME_DURATIONS = [600, 600];
const DIZZY_FRAME_DURATIONS = Array.from({ length: 8 }, () => 120);

/** Scaling factor for calculating the size of the subagent pets. */
const SUBAGENT_PET_SCALE = 0.5;
/** Maximum number of subagent pets shown at once. */
const SUBAGENT_PET_MAX_COUNT = 10;
/** Delay between subagent pet arrivals, in milliseconds. */
const SUBAGENT_PET_ARRIVAL_DELAY = 120;
/** Maximum stacking height (CSS pixels) before subagent pets share space. */
const SUBAGENT_PET_MAX_STACKING_HEIGHT = 500;
/** Tolerance for fractional pixels when checking subagent pet bounds. */
const SUBAGENT_PET_BOUNDARY_EPSILON = 0.01;
/** Distance kept between subagent pets and the edges of their platform. */
const SUBAGENT_PET_EDGE_INSET = 12;

interface ChatPetSpriteSource {
	readonly url: string;
	readonly frameWidth: number;
	readonly frameHeight?: number;
	readonly frameCount: number;
	/** Maps animation steps to source-sheet frames without duplicating identical poses. */
	readonly frameIndices?: readonly number[];
	readonly fixedOrientationDecorations?: readonly IChatPetFixedOrientationDecoration[];
	readonly frameDurations: readonly number[];
	readonly iterations: number;
	readonly accessoryRigFrame?: number;
}

interface ChatPetSpriteSources {
	readonly animated: ChatPetSpriteSource;
	readonly reducedMotion: ChatPetSpriteSource;
}

interface ChatPetSpriteElement {
	readonly container: HTMLElement;
	readonly image: HTMLImageElement;
	readonly accessoryImages?: readonly HTMLImageElement[];
	readonly canvas: HTMLCanvasElement;
	color: ChatPetColor;
	activeAccessory?: ChatPetAccessoryId;
	activeAccessoryImage?: HTMLImageElement;
	redrawFrame?: () => void;
}

/** Supplies shared appearance, geometry, and animation services to a subagent pet. */
interface SubagentPetHost {
	readonly layer: HTMLElement;
	readonly overlay: HTMLElement;
	readonly eyes: HTMLElement;
	readonly onDidChangeAnimationVisibility: Event<void>;
	readonly enabled: boolean;
	readonly motionReduced: boolean;
	readonly variant: ChatPetVariant;
	readonly color: ChatPetColor;
	readonly accessory: ChatPetAccessoryId | undefined;
	readonly scale: number;
	readonly random: () => number;
	isAnimationVisible(element: HTMLElement): boolean;
	observeAnimationVisibility(element: HTMLElement): IDisposable;
	getDragBounds(): DOMRect;
	getMovementBounds(): DOMRect;
	getLanding(size: number): { left: number; top: number } | undefined;
	hide(pet: SubagentPet): void;
	scheduleResize(): void;
	startAnimation(source: ChatPetSpriteSource, sprite: ChatPetSpriteElement, animation: MutableDisposable<IDisposable>, onComplete?: () => void, reverse?: boolean, onFrame?: (frameIndex: number) => void, renderFrame?: (context: CanvasRenderingContext2D, frameIndex: number) => boolean): void;
}

interface ChatPetPendingRender {
	readonly generation: number;
	readonly sprite: ChatPetSpriteElement;
	readonly bodySource: ChatPetSpriteSource;
	readonly accessorySource: IChatPetAccessoryImageSource | undefined;
	readonly accessoryImage: HTMLImageElement | undefined;
	readonly accessory: ChatPetAccessoryId | undefined;
	readonly state: ChatPetState;
	readonly frameIndex?: number;
	readonly useStaticSprite: boolean;
}

interface ChatPetPendingAccessorySwitch {
	readonly generation: number;
	readonly sprite: ChatPetSpriteElement;
	readonly source: IChatPetAccessoryImageSource;
	readonly image: HTMLImageElement;
	readonly accessory: ChatPetAccessoryId;
}

export const CHAT_PET_SING_FIXED_ORIENTATION_DECORATIONS: readonly IChatPetFixedOrientationDecoration[] = [
	{
		frameBounds: [
			[16, 36, 80, 52],
			[16, 36, 80, 52],
			[16, 36, 80, 52],
			[16, 36, 80, 52],
		],
		sourceFrame: 0,
	},
	{
		frameBounds: [
			[96, 8, 160, 72],
			[96, 4, 160, 68],
			[100, 0, 164, 64],
			[92, 4, 156, 68],
		],
		sourceFrame: 0,
	},
];

interface ChatPetPointerSample {
	readonly x: number;
	readonly y: number;
	readonly time: number;
}

interface ChatPetThrowVelocity {
	readonly x: number;
	readonly y: number;
}

interface ChatPetThrowMotion extends ChatPetThrowVelocity {
	readonly left: number;
	readonly top: number;
}

type ChatPetWall = 'left' | 'right';

interface ChatPetThrowBounds {
	readonly minimumLeft: number;
	readonly maximumLeft: number;
	readonly minimumTop: number;
}

interface ChatPetThrowGeometry {
	readonly bounds: ChatPetThrowBounds;
	readonly displaySize: number;
	readonly overlayLeft: number;
	readonly overlayTop: number;
	readonly floorTop: number;
}

interface ChatPetLanding {
	readonly left: number;
	readonly top: number;
	readonly platform: IChatPetPlatform | undefined;
}

interface ChatPetThrowStep extends ChatPetThrowMotion {
	readonly wall: ChatPetWall | undefined;
}

export function getChatPetBuddyName(quality: string | undefined): 'buddy-idle-stable' | 'buddy-idle-insiders' {
	return quality === 'stable' ? 'buddy-idle-stable' : 'buddy-idle-insiders';
}

const spriteSources = new Map<ChatPetVariant, Record<ChatPetState, ChatPetSpriteSources>>();
const speechSpriteSources = new Map<ChatPetVariant, ChatPetSpriteSources>();
const respawnSpriteSources = new Map<ChatPetVariant, ChatPetSpriteSources>();

export function doesChatPetStateTrackCursor(state: ChatPetState | undefined): boolean {
	return state !== undefined && state !== 'sleep' && state !== 'waking' && state !== 'typing' && state !== 'painting' && state !== 'buttonPress' && state !== 'complete' && state !== 'jump' && state !== 'love' && state !== 'cool' && state !== 'yappingMouthOpen' && state !== 'sing' && state !== 'speechless' && state !== 'worry' && state !== 'dizzy' && state !== 'falling' && state !== 'wallImpact' && state !== 'splat';
}

export function doesChatPetStateBlink(state: ChatPetState | undefined, frameIndex?: number): boolean {
	return (state === 'typing' || state === 'painting' || state === 'buttonPress' || state === 'love')
		&& (state !== 'buttonPress' || frameIndex !== BUTTON_PRESS_FRAME_DURATIONS.length - 1);
}

export function getChatPetSpriteName(state: ChatPetState, quality: string | undefined): string {
	const variant = quality === 'stable' ? 'stable' : 'insiders';
	switch (state) {
		case 'love':
			return `buddy-love-${variant}`;
		case 'clapping':
			return `buddy-clapping-${variant}`;
		case 'cool':
			return `buddy-cool-${variant}`;
		case 'buttonPress':
			return `buddy-press-button-${variant}`;
		case 'falling':
			return `buddy-falling-${variant}`;
		case 'jump':
			return `buddy-jump-${variant}`;
		case 'dizzy':
			return `buddy-dizzy-${variant}`;
		case 'wallImpact':
			return `buddy-wall-impact-${variant}`;
		case 'splat':
			return `buddy-splat-${variant}`;
		case 'sleep':
			return `buddy-sleep-${variant}`;
		case 'waking':
			return `buddy-waking-${variant}`;
		case 'typing':
			return `buddy-typing-${variant}`;
		case 'painting':
			return `buddy-painting-${variant}`;
		case 'rendering':
		case 'achievementUnlocked':
			return `buddy-rendering-${variant}`;
		case 'yappingMouthOpen':
			return `buddy-yapping-${variant}`;
		case 'sing':
		case 'speechless':
		case 'worry':
			return `buddy-${state}-${variant}`;
		default:
			return getChatPetBuddyName(quality);
	}
}

export function getChatPetFrameDurations(state: ChatPetState): readonly number[] {
	switch (state) {
		case 'sleep':
			return SLEEP_FRAME_DURATIONS;
		case 'waking':
			return WAKE_FRAME_DURATIONS;
		case 'typing':
			return TYPING_FRAME_DURATIONS;
		case 'painting':
			return PAINTING_FRAME_DURATIONS;
		case 'buttonPress':
			return BUTTON_PRESS_FRAME_DURATIONS;
		case 'falling':
			return FALLING_FRAME_DURATIONS;
		case 'jump':
			return JUMP_FRAME_DURATIONS;
		case 'splat':
			return SPLAT_FRAME_DURATIONS;
		case 'rendering':
		case 'achievementUnlocked':
			return IDLE_FRAME_DURATIONS;
		case 'clapping':
			return CLAPPING_FRAME_DURATIONS;
		case 'love':
			return LOVE_FRAME_DURATIONS;
		case 'cool':
			return COOL_FRAME_DURATIONS;
		case 'sing':
			return SING_FRAME_DURATIONS;
		case 'speechless':
			return SPEECHLESS_FRAME_DURATIONS;
		case 'worry':
			return WORRY_FRAME_DURATIONS;
		case 'dizzy':
			return DIZZY_FRAME_DURATIONS;
		case 'wallImpact':
			return [];
		case 'yappingMouthOpen':
		case 'yapping':
			return [];
		default:
			return IDLE_FRAME_DURATIONS;
	}
}

function createSpriteSources(name: string, state: ChatPetState, tracksCursor = true, sourceWidth?: number, sourceHeight = CHAT_PET_SOURCE_SIZE, fixedOrientationDecorations?: readonly IChatPetFixedOrientationDecoration[]): ChatPetSpriteSources {
	const root = 'vs/workbench/contrib/chat/browser/widget/media/chatPet';
	const suffix = tracksCursor ? '-tracking-96' : `-${sourceHeight}`;
	const frameDurations = getChatPetFrameDurations(state);
	const coalesceIdleFrames = state === 'idle' || state === 'rendering' || state === 'achievementUnlocked';
	const frameWidth = sourceWidth ?? (state === 'typing'
		? CHAT_PET_TYPING_SOURCE_WIDTH
		: state === 'buttonPress'
			? CHAT_PET_BUTTON_PRESS_SOURCE_WIDTH
			: CHAT_PET_SOURCE_SIZE);
	const staticSource = {
		url: FileAccess.asBrowserUri(`${root}/${name}${suffix}.png`).toString(true),
		frameWidth,
		frameHeight: sourceHeight,
		frameCount: 1,
		fixedOrientationDecorations,
		frameDurations: [],
		iterations: 1,
		accessoryRigFrame: getChatPetReducedMotionRigFrame(state),
	};
	return {
		animated: frameDurations.length === 0 ? staticSource : {
			url: FileAccess.asBrowserUri(`${root}/${name}${suffix}.spritesheet.png`).toString(true),
			frameWidth,
			frameHeight: sourceHeight,
			frameCount: frameDurations.length,
			fixedOrientationDecorations,
			frameDurations: coalesceIdleFrames ? IDLE_ANIMATION_FRAME_DURATIONS : frameDurations,
			frameIndices: coalesceIdleFrames ? IDLE_ANIMATION_FRAME_INDICES : undefined,
			iterations: state === 'waking' || state === 'buttonPress' || state === 'cool' || state === 'splat' || state === 'jump' ? 1 : Infinity,
		},
		reducedMotion: staticSource,
	};
}

export function getChatPetSpeechFrameDurations(): readonly number[] {
	return SPEECH_FRAME_DURATIONS;
}

export function getChatPetRespawnFrameDurations(): readonly number[] {
	return RESPAWN_FRAME_DURATIONS;
}

export function getChatPetSpriteSources(variant: ChatPetVariant): Record<ChatPetState, ChatPetSpriteSources> {
	let sources = spriteSources.get(variant);
	if (!sources) {
		const createStateSpriteSources = (state: ChatPetState) => createSpriteSources(getChatPetSpriteName(state, variant), state, doesChatPetStateTrackCursor(state));
		sources = {
			idle: createStateSpriteSources('idle'),
			sleep: createSpriteSources(getChatPetSpriteName('sleep', variant), 'sleep', false, CHAT_PET_SLEEP_SOURCE_WIDTH),
			waking: createSpriteSources(getChatPetSpriteName('waking', variant), 'waking', false, CHAT_PET_SLEEP_SOURCE_WIDTH),
			typing: createStateSpriteSources('typing'),
			rendering: createStateSpriteSources('rendering'),
			painting: createSpriteSources(getChatPetSpriteName('painting', variant), 'painting', false, CHAT_PET_PAINTING_SOURCE_WIDTH),
			achievementUnlocked: createStateSpriteSources('achievementUnlocked'),
			buttonPress: createStateSpriteSources('buttonPress'),
			complete: createStateSpriteSources('complete'),
			love: createStateSpriteSources('love'),
			clapping: createStateSpriteSources('clapping'),
			jump: createStateSpriteSources('jump'),
			cool: createStateSpriteSources('cool'),
			yapping: createStateSpriteSources('yapping'),
			yappingMouthOpen: createStateSpriteSources('yappingMouthOpen'),
			sing: createSpriteSources(getChatPetSpriteName('sing', variant), 'sing', false, CHAT_PET_SING_SOURCE_WIDTH, CHAT_PET_SING_SOURCE_HEIGHT, CHAT_PET_SING_FIXED_ORIENTATION_DECORATIONS),
			speechless: createStateSpriteSources('speechless'),
			worry: createStateSpriteSources('worry'),
			dizzy: createSpriteSources(getChatPetSpriteName('dizzy', variant), 'dizzy', false, undefined, CHAT_PET_DIZZY_SOURCE_HEIGHT),
			falling: createStateSpriteSources('falling'),
			wallImpact: createStateSpriteSources('wallImpact'),
			splat: createStateSpriteSources('splat'),
		};
		spriteSources.set(variant, sources);
	}

	return sources;
}

function getSpeechSpriteSources(variant: ChatPetVariant): ChatPetSpriteSources {
	let sources = speechSpriteSources.get(variant);
	if (!sources) {
		const root = 'vs/workbench/contrib/chat/browser/widget/media/chatPet';
		const name = `buddy-speech-${variant}-96`;
		sources = {
			animated: {
				url: FileAccess.asBrowserUri(`${root}/${name}.spritesheet.png`).toString(true),
				frameWidth: CHAT_PET_SOURCE_SIZE,
				frameCount: SPEECH_FRAME_DURATIONS.length,
				frameDurations: SPEECH_FRAME_DURATIONS,
				iterations: Infinity,
			},
			reducedMotion: {
				url: FileAccess.asBrowserUri(`${root}/${name}.png`).toString(true),
				frameWidth: CHAT_PET_SOURCE_SIZE,
				frameCount: 1,
				frameDurations: [],
				iterations: 1,
			},
		};
		speechSpriteSources.set(variant, sources);
	}
	return sources;
}

function getRespawnSpriteSources(variant: ChatPetVariant): ChatPetSpriteSources {
	let sources = respawnSpriteSources.get(variant);
	if (!sources) {
		const root = 'vs/workbench/contrib/chat/browser/widget/media/chatPet';
		const name = `buddy-respawn-${variant}-96`;
		sources = {
			animated: {
				url: FileAccess.asBrowserUri(`${root}/${name}.spritesheet.png`).toString(true),
				frameWidth: CHAT_PET_SOURCE_SIZE,
				frameCount: RESPAWN_FRAME_DURATIONS.length,
				frameDurations: RESPAWN_FRAME_DURATIONS,
				iterations: 1,
			},
			reducedMotion: {
				url: FileAccess.asBrowserUri(`${root}/${name}.png`).toString(true),
				frameWidth: CHAT_PET_SOURCE_SIZE,
				frameCount: 1,
				frameDurations: [],
				iterations: 1,
			},
		};
		respawnSpriteSources.set(variant, sources);
	}
	return sources;
}

function doesChatPetStateSpeak(state: ChatPetState | undefined): boolean {
	return state === 'rendering' || state === 'achievementUnlocked';
}

export function drawChatPetAchievementStar(context: CanvasRenderingContext2D, color: ChatPetColor): void {
	context.fillStyle = getChatPetBodyColor(color);
	context.fillRect(56, 34, 24, 24);
	context.fillStyle = 'rgb(255, 205, 15)';
	const rows = ['..#..', '.###.', '#####', '.#.#.', '#...#'];
	for (let y = 0; y < rows.length; y++) {
		for (let x = 0; x < rows[y].length; x++) {
			if (rows[y][x] === '#') {
				context.fillRect(58 + x * 4, 36 + y * 4, 4, 4);
			}
		}
	}
}

/**
 * Mirrors the dots of the speech bubble drawn on the canvas in place. A bubble placed to the left of the pet is
 * flipped as a whole so that its tail keeps pointing at the pet; mirroring the dots back keeps them appearing
 * from left to right.
 */
function mirrorChatPetSpeechBubbleDots(context: CanvasRenderingContext2D): void {
	const [left, top, right, bottom] = CHAT_PET_SPEECH_BUBBLE_DOTS_BOUNDS;
	const width = right - left;
	const height = bottom - top;
	context.save();
	context.translate(left + right, 0);
	context.scale(-1, 1);
	context.drawImage(context.canvas, left, top, width, height, left, top, width, height);
	context.restore();
}

export function isChatPetImageSource(image: Pick<HTMLImageElement, 'getAttribute'>, source: string): boolean {
	return image.getAttribute('src') === source;
}

export function getChatPetBaseState(hasActiveRequest: boolean, needsInput: boolean, confirmationAttentionExpired: boolean, hasInput: boolean, idleExpired: boolean, isGeneratingImage = false): ChatPetState {
	if (needsInput) {
		return confirmationAttentionExpired ? 'idle' : 'clapping';
	}
	if (hasActiveRequest) {
		return isGeneratingImage ? 'painting' : 'rendering';
	}
	if (idleExpired) {
		return 'sleep';
	}
	if (hasInput) {
		return 'typing';
	}
	return 'idle';
}

export function getChatPetListPadding(enabled: boolean, visible: boolean, scale: number): number {
	return enabled && visible ? CHAT_PET_DISPLAY_SIZE * scale : 0;
}

export function isChatPetVisible(enabled: boolean, windowActive = true): boolean {
	return enabled && windowActive;
}

export function isChatPetWindowActive(activeWindowId: number, targetWindowId: number): boolean {
	return activeWindowId === targetWindowId;
}

export function shouldClaimChatPetWindowOnConstruction(windowActive: boolean, documentFocused: boolean): boolean {
	return windowActive && documentFocused;
}

export function isChatPetKeyboardInteractionEnabled(enabled: boolean, isDead: boolean, hasPointerInteraction: boolean, isAirborne: boolean): boolean {
	return enabled && !isDead && !hasPointerInteraction && !isAirborne;
}

function isChatPetYapState(state: ChatPetState | undefined): boolean {
	return state === 'yapping' || state === 'yappingMouthOpen';
}

export function getChatPetRenderedState(baseState: ChatPetState, transientState: ChatPetState | undefined, isDragging: boolean): ChatPetState {
	if (isDragging) {
		return 'idle';
	}
	if (isChatPetYapState(transientState) && baseState !== 'idle') {
		return baseState;
	}
	return transientState ?? baseState;
}

type ChatPetAnimationFrame = { frameIndex: number; complete: true } | { frameIndex: number; complete: false; nextFrameDelay: number };

export function getChatPetAnimationFrame(frameDurations: readonly number[], elapsed: number, iterations: number, reverse = false): ChatPetAnimationFrame {
	if (frameDurations.length === 0) {
		return { frameIndex: 0, complete: true };
	}

	const totalDuration = frameDurations.reduce((total, duration) => total + duration, 0);
	const lastFrameIndex = frameDurations.length - 1;
	if (elapsed >= totalDuration * iterations) {
		return { frameIndex: reverse ? 0 : lastFrameIndex, complete: true };
	}
	const iterationElapsed = Math.max(0, elapsed) % totalDuration;
	let frameEnd = 0;
	for (let animationFrameIndex = 0; animationFrameIndex < frameDurations.length; animationFrameIndex++) {
		const frameIndex = reverse ? lastFrameIndex - animationFrameIndex : animationFrameIndex;
		frameEnd += frameDurations[frameIndex];
		if (iterationElapsed < frameEnd) {
			return { frameIndex, complete: false, nextFrameDelay: frameEnd - iterationElapsed };
		}
	}
	return { frameIndex: reverse ? 0 : lastFrameIndex, complete: false, nextFrameDelay: totalDuration };
}

function getTransientStateDuration(state: ChatPetState): number {
	switch (state) {
		case 'buttonPress':
			return BUTTON_PRESS_STATE_DURATION;
		case 'complete':
			return COMPLETE_STATE_DURATION;
		case 'splat':
			return SPLAT_STATE_DURATION;
		case 'jump':
			return JUMP_STATE_DURATION;
		case 'love':
			return LOVE_STATE_DURATION;
		case 'cool':
			return COOL_STATE_DURATION;
		case 'sing':
			return SING_STATE_DURATION;
		case 'speechless':
			return SPEECHLESS_STATE_DURATION;
		case 'worry':
			return WORRY_STATE_DURATION;
		case 'dizzy':
			return DIZZY_STATE_DURATION;
		case 'achievementUnlocked':
			return CHAT_PET_ACHIEVEMENT_UNLOCKED_DURATION;
		case 'waking':
			return WAKE_STATE_DURATION;
		default:
			return TRANSIENT_STATE_DURATION;
	}
}

export function getChatPetClickInteraction(random: number, previousInteraction?: ChatPetClickInteraction): ChatPetClickInteraction {
	if (random < CHAT_PET_ICON_TRANSFORMATION_CHANCE) {
		return 'complete';
	}
	const yappingThreshold = CHAT_PET_ICON_TRANSFORMATION_CHANCE + CHAT_PET_YAPPING_CHANCE;
	if (random < yappingThreshold) {
		return 'yapping';
	}

	const interactions: readonly ChatPetClickInteraction[] = ['buttonPress', 'love', 'cool', 'sing', 'speechless', 'worry'];
	const availableInteractions = interactions.filter(interaction => interaction !== previousInteraction);
	const normalizedRandom = (random - yappingThreshold) / (1 - yappingThreshold);
	return availableInteractions[Math.min(Math.floor(normalizedRandom * availableInteractions.length), availableInteractions.length - 1)];
}

export function getChatPetBlinkDelay(random: number): number {
	const normalizedRandom = Math.max(0, Math.min(1, random));
	return BLINK_MIN_DELAY + Math.round(normalizedRandom * (BLINK_MAX_DELAY - BLINK_MIN_DELAY));
}

export function getChatPetGazeDirection(cursorX: number, cursorY: number, petCenterX: number, petCenterY: number): readonly [number, number] {
	const deltaX = cursorX - petCenterX;
	const deltaY = cursorY - petCenterY;
	const distance = Math.hypot(deltaX, deltaY);
	if (distance === 0) {
		return [0, 0];
	}

	return [
		Math.round(deltaX / distance),
		Math.round(deltaY / distance),
	];
}

export function getChatPetEyeAccessoryGazeOffset(gazeDirection: readonly [number, number]): readonly [number, number] {
	return [gazeDirection[0] * 4, gazeDirection[1] * 4];
}

export class ChatPetBlinkController extends Disposable {

	private readonly _blinkScheduler = this._register(new RunOnceScheduler(() => this._startBlink(), 0));
	private _enabled = false;
	private _blinking = false;

	constructor(
		private readonly onBlinkChange: (blinking: boolean) => void,
		private readonly random: () => number = Math.random,
	) {
		super();
	}

	setEnabled(enabled: boolean): void {
		if (this._enabled === enabled) {
			return;
		}

		this._enabled = enabled;
		this._blinkScheduler.cancel();
		this._setBlinking(false);
		if (enabled) {
			this._scheduleBlink();
		}
	}

	onAnimationComplete(): void {
		if (!this._blinking) {
			return;
		}

		this._setBlinking(false);
		if (this._enabled) {
			this._scheduleBlink();
		}
	}

	private _scheduleBlink(): void {
		this._blinkScheduler.schedule(getChatPetBlinkDelay(this.random()));
	}

	private _startBlink(): void {
		if (this._enabled) {
			this._setBlinking(true);
		}
	}

	private _setBlinking(blinking: boolean): void {
		if (this._blinking === blinking) {
			return;
		}
		this._blinking = blinking;
		this.onBlinkChange(blinking);
	}
}

type ChatPetFacingDirection = 'left' | 'right';

export class ChatPetFacingController {

	private _direction: ChatPetFacingDirection = 'right';
	private _tracksCursor = false;

	get direction(): ChatPetFacingDirection {
		return this._direction;
	}

	setDirection(direction: ChatPetFacingDirection): void {
		this._direction = direction;
	}

	setState(state: ChatPetState, isDragging: boolean): void {
		this._tracksCursor = state === 'idle' && !isDragging;
	}

	snapToCursor(cursorX: number, petCenterX: number): ChatPetFacingDirection {
		if (cursorX < petCenterX) {
			this.setDirection('left');
		} else if (cursorX > petCenterX) {
			this.setDirection('right');
		}
		return this._direction;
	}

	update(cursorX: number, petCenterX: number): ChatPetFacingDirection {
		if (this._tracksCursor) {
			return this.snapToCursor(cursorX, petCenterX);
		}
		return this._direction;
	}
}

export class ChatPetDirectionChangeController {

	private _lastDirection: ChatPetFacingDirection | undefined;
	private _lastDirectionChangeTime: number | undefined;
	private _directionChangeCount = 0;

	constructor(
		private readonly directionChangeCount = DIZZY_DIRECTION_CHANGE_COUNT,
		private readonly maxDirectionChangeInterval = DIZZY_DIRECTION_CHANGE_MAX_INTERVAL,
	) { }

	record(direction: ChatPetFacingDirection, timestamp: number): boolean {
		if (this._lastDirection === direction) {
			return false;
		}
		if (this._lastDirection === undefined) {
			this._lastDirection = direction;
			this._lastDirectionChangeTime = timestamp;
			return false;
		}
		if (this._lastDirectionChangeTime !== undefined && timestamp - this._lastDirectionChangeTime > this.maxDirectionChangeInterval) {
			this._directionChangeCount = 0;
		}

		this._lastDirection = direction;
		this._lastDirectionChangeTime = timestamp;
		this._directionChangeCount++;
		if (this._directionChangeCount < this.directionChangeCount) {
			return false;
		}

		this.reset();
		return true;
	}

	reset(): void {
		this._lastDirection = undefined;
		this._lastDirectionChangeTime = undefined;
		this._directionChangeCount = 0;
	}
}

export function getChatPetHorizontalPosition(left: number, minimumLeft: number, maximumLeft: number): number {
	return Math.max(minimumLeft, Math.min(Math.max(minimumLeft, maximumLeft), left));
}

export function getChatPetDefaultHorizontalPosition(minimumLeft: number, maximumLeft: number): number {
	return Math.max(minimumLeft, maximumLeft - CHAT_PET_DEFAULT_RIGHT_INSET);
}

export function getChatPetRestoredHorizontalPosition(position: ChatPetHorizontalPosition | undefined, minimumLeft: number, maximumLeft: number): number {
	return position === undefined
		? getChatPetDefaultHorizontalPosition(minimumLeft, maximumLeft)
		: typeof position === 'number'
			? getChatPetHorizontalPosition(minimumLeft + position * Math.max(0, maximumLeft - minimumLeft), minimumLeft, maximumLeft)
			: getChatPetAnchoredHorizontalPosition(position, minimumLeft, maximumLeft);
}

export function getChatPetRelativeHorizontalPosition(left: number, minimumLeft: number, maximumLeft: number): number | undefined {
	const horizontalRange = maximumLeft - minimumLeft;
	if (horizontalRange <= 0) {
		return undefined;
	}
	return Math.max(0, Math.min(1, (left - minimumLeft) / horizontalRange));
}

export function getChatPetHorizontalAnchor(left: number, minimumLeft: number, maximumLeft: number): ChatPetHorizontalAnchor {
	const clampedLeft = getChatPetHorizontalPosition(left, minimumLeft, maximumLeft);
	const normalizedMaximumLeft = Math.max(minimumLeft, maximumLeft);
	const leftInset = clampedLeft - minimumLeft;
	const rightInset = normalizedMaximumLeft - clampedLeft;
	return leftInset <= rightInset
		? { edge: 'left', inset: leftInset }
		: { edge: 'right', inset: rightInset };
}

export function getChatPetAnchoredHorizontalPosition(anchor: ChatPetHorizontalAnchor, minimumLeft: number, maximumLeft: number): number {
	const normalizedMaximumLeft = Math.max(minimumLeft, maximumLeft);
	const left = anchor.edge === 'left'
		? minimumLeft + anchor.inset
		: normalizedMaximumLeft - anchor.inset;
	return getChatPetHorizontalPosition(left, minimumLeft, normalizedMaximumLeft);
}

export function getChatPetScale(scale: number, delta: number): number {
	return Math.max(CHAT_PET_MIN_SCALE, Math.round((scale + delta) * 10) / 10);
}

export function getChatPetDragPosition(left: number, top: number, minimumLeft: number, maximumLeft: number, minimumTop: number, maximumTop: number): readonly [number, number] {
	return [
		getChatPetHorizontalPosition(left, minimumLeft, maximumLeft),
		Math.max(minimumTop, Math.min(Math.max(minimumTop, maximumTop), top)),
	];
}

export function getChatPetThrowVelocity(samples: readonly ChatPetPointerSample[], releaseTime: number): ChatPetThrowVelocity | undefined {
	if (samples.length < 2) {
		return undefined;
	}

	const latest = samples[samples.length - 1];
	if (releaseTime - latest.time > THROW_RELEASE_GRACE_DURATION) {
		return undefined;
	}

	let first = latest;
	for (let index = samples.length - 2; index >= 0; index--) {
		const sample = samples[index];
		if (latest.time - sample.time > THROW_VELOCITY_SAMPLE_DURATION) {
			break;
		}
		first = sample;
	}

	const elapsed = Math.max(16, latest.time - first.time);
	const velocityX = (latest.x - first.x) / elapsed * 1_000;
	const velocityY = (latest.y - first.y) / elapsed * 1_000;
	const speed = Math.hypot(velocityX, velocityY);
	if (speed < THROW_MIN_VELOCITY) {
		return undefined;
	}

	const velocityScale = Math.min(1, THROW_MAX_VELOCITY / speed);
	return {
		x: velocityX * velocityScale,
		y: velocityY * velocityScale,
	};
}

export function getChatPetWallReboundVelocity(velocity: ChatPetThrowVelocity): ChatPetThrowVelocity {
	return {
		x: -velocity.x * THROW_WALL_RESTITUTION,
		y: velocity.y,
	};
}

export function getChatPetMouseBounceVelocity(motion: ChatPetThrowVelocity, pointerVelocity: ChatPetThrowVelocity, pointerX: number, petLeft: number, petWidth: number): ChatPetThrowVelocity {
	const petCenter = petLeft + petWidth / 2;
	const horizontalOffset = petWidth > 0 ? Math.max(-1, Math.min(1, (petCenter - pointerX) / (petWidth / 2))) : 0;
	const horizontalVelocity = motion.x * MOUSE_BOUNCE_HORIZONTAL_RETENTION
		+ pointerVelocity.x * MOUSE_BOUNCE_HORIZONTAL_TRANSFER
		+ horizontalOffset * MOUSE_BOUNCE_EDGE_KICK;
	const upwardVelocity = Math.max(
		MOUSE_BOUNCE_MIN_UPWARD_VELOCITY,
		Math.max(0, motion.y) * MOUSE_BOUNCE_VERTICAL_RESTITUTION + Math.max(0, -pointerVelocity.y) * MOUSE_BOUNCE_UPWARD_TRANSFER,
	);
	return {
		x: Math.max(-MOUSE_BOUNCE_MAX_HORIZONTAL_VELOCITY, Math.min(MOUSE_BOUNCE_MAX_HORIZONTAL_VELOCITY, horizontalVelocity)),
		y: -Math.min(MOUSE_BOUNCE_MAX_UPWARD_VELOCITY, upwardVelocity),
	};
}

export function isChatPetMouseContact(pointerX: number, pointerY: number, petBounds: Pick<DOMRect, 'bottom' | 'left' | 'right' | 'top'>): boolean {
	return pointerX >= petBounds.left && pointerX <= petBounds.right && pointerY >= petBounds.top && pointerY <= petBounds.bottom;
}

export function isChatPetMouseBounceEligible(verticalVelocity: number): boolean {
	return verticalVelocity > 0;
}

export function isChatPetMouseBounceGracePeriodElapsed(now: number, availableAt: number): boolean {
	return now >= availableAt;
}

export function shouldDismissChatPetBounceResult(state: ChatPetState): boolean {
	return state !== 'idle' && state !== 'splat';
}

export function shouldCelebrateChatPetBounceScore(score: number): boolean {
	return score >= CHAT_PET_CONFETTI_SCORE;
}

function getChatPetMouseCollisionAxisInterval(start: number, end: number, minimum: number, maximum: number): readonly [number, number] | undefined {
	const delta = end - start;
	if (delta === 0) {
		return start >= minimum && start <= maximum ? [0, 1] : undefined;
	}
	const first = (minimum - start) / delta;
	const second = (maximum - start) / delta;
	const entry = Math.min(first, second);
	const exit = Math.max(first, second);
	if (exit < 0 || entry > 1) {
		return undefined;
	}
	return [Math.max(0, entry), Math.min(1, exit)];
}

export function getChatPetMouseCollisionTime(previousLeft: number, previousTop: number, left: number, top: number, petWidth: number, petHeight: number, pointerX: number, pointerY: number): number | undefined {
	const horizontal = getChatPetMouseCollisionAxisInterval(previousLeft, left, pointerX - petWidth, pointerX);
	const vertical = getChatPetMouseCollisionAxisInterval(previousTop, top, pointerY - petHeight, pointerY);
	if (!horizontal || !vertical) {
		return undefined;
	}
	const entry = Math.max(horizontal[0], vertical[0]);
	const exit = Math.min(horizontal[1], vertical[1]);
	return entry <= exit ? entry : undefined;
}

export function getChatPetThrowRotation(rotation: number, horizontalDistance: number, verticalVelocity: number, elapsed: number): number {
	const selfRightingProgress = Math.max(0, Math.min(1, (verticalVelocity - THROW_SELF_RIGHTING_START_VELOCITY) / -THROW_SELF_RIGHTING_START_VELOCITY));
	const nextRotation = rotation + horizontalDistance * THROW_ROTATION_PER_PIXEL * (1 - selfRightingProgress);
	const uprightRotation = horizontalDistance > 0
		? Math.ceil(nextRotation / 360) * 360
		: horizontalDistance < 0
			? Math.floor(nextRotation / 360) * 360
			: Math.round(nextRotation / 360) * 360;
	const rotationDelta = uprightRotation - nextRotation;
	const maximumCorrection = THROW_SELF_RIGHTING_SPEED * Math.max(0, elapsed) / 1_000 * selfRightingProgress;
	return Math.abs(rotationDelta) <= maximumCorrection
		? uprightRotation
		: nextRotation + Math.sign(rotationDelta) * maximumCorrection;
}

export function advanceChatPetThrow(motion: ChatPetThrowMotion, elapsed: number, bounds: ChatPetThrowBounds, maximumFallSpeed?: number): ChatPetThrowStep {
	const duration = Math.max(0, elapsed) / 1_000;
	const startLeft = getChatPetHorizontalPosition(motion.left, bounds.minimumLeft, bounds.maximumLeft);
	const projectedLeft = startLeft + motion.x * duration;
	const hasHorizontalRange = bounds.maximumLeft > bounds.minimumLeft;
	let wall: ChatPetWall | undefined;
	let motionDuration = duration;
	let left = hasHorizontalRange ? projectedLeft : bounds.minimumLeft;

	if (hasHorizontalRange && projectedLeft < bounds.minimumLeft) {
		wall = 'left';
		motionDuration *= (bounds.minimumLeft - startLeft) / (projectedLeft - startLeft);
		left = bounds.minimumLeft;
	} else if (hasHorizontalRange && projectedLeft > bounds.maximumLeft) {
		wall = 'right';
		motionDuration *= (bounds.maximumLeft - startLeft) / (projectedLeft - startLeft);
		left = bounds.maximumLeft;
	}

	const accelerationDuration = maximumFallSpeed === undefined
		? motionDuration
		: Math.min(motionDuration, Math.max(0, (maximumFallSpeed - motion.y) / THROW_GRAVITY));
	const steadyDuration = motionDuration - accelerationDuration;
	let top = motion.top
		+ motion.y * accelerationDuration
		+ THROW_GRAVITY * accelerationDuration * accelerationDuration / 2
		+ (maximumFallSpeed ?? 0) * steadyDuration;
	let velocityY = motion.y + THROW_GRAVITY * accelerationDuration;
	if (maximumFallSpeed !== undefined) {
		velocityY = Math.min(velocityY, maximumFallSpeed);
	}
	if (top < bounds.minimumTop) {
		top = bounds.minimumTop;
		velocityY = Math.abs(velocityY) * THROW_CEILING_RESTITUTION;
	}

	return {
		left,
		top,
		x: hasHorizontalRange ? motion.x : 0,
		y: velocityY,
		wall,
	};
}

export function shouldSettleChatPetThrow(startTime: number, currentTime: number, top: number, verticalVelocity: number, floorTop: number): boolean {
	return currentTime - startTime >= THROW_MAX_DURATION || (top > floorTop && verticalVelocity >= 0);
}

export function getChatPetFallTarget(petLeft: number, petTop: number, petWidth: number, petHeight: number, platforms: readonly IChatPetPlatform[], floorBottom: number): ChatPetLanding {
	const floorTop = floorBottom - petHeight;
	return getChatPetThrowLanding(petLeft, petTop, petLeft, Math.max(petTop + 1, floorTop), petWidth, petHeight, platforms, floorTop)
		?? { left: petLeft, top: petTop, platform: undefined };
}

export function getChatPetThrowLanding(previousLeft: number, previousTop: number, left: number, top: number, petWidth: number, petHeight: number, platforms: readonly IChatPetPlatform[], floorTop: number): ChatPetLanding | undefined {
	if (top <= previousTop) {
		return undefined;
	}

	const getLeftAtTop = (targetTop: number) => previousLeft + (left - previousLeft) * (targetTop - previousTop) / (top - previousTop);
	let landing: ChatPetLanding | undefined = previousTop <= floorTop && top >= floorTop
		? { left: getLeftAtTop(floorTop), top: floorTop, platform: undefined }
		: undefined;
	for (const platform of platforms) {
		const platformLandingTop = platform.top - petHeight;
		if (previousTop > platformLandingTop || top < platformLandingTop || landing && platformLandingTop >= landing.top) {
			continue;
		}
		const landingLeft = getLeftAtTop(platformLandingTop);
		const petCenter = landingLeft + petWidth / 2;
		if (petCenter >= platform.left && petCenter <= platform.right) {
			landing = { left: landingLeft, top: platformLandingTop, platform };
		}
	}
	return landing;
}

/**
 * The surface to climb once the one under the pet stops holding it: the nearest default surface
 * at or above `groundTop`. Any surface below takes precedence, since the pet can fall onto it.
 */
export function getChatPetRaisedPlatform(platforms: readonly IChatPetPlatform[], petCenterX: number, groundTop: number): IChatPetPlatform | undefined {
	let raised: IChatPetPlatform | undefined;
	for (const platform of platforms) {
		if (petCenterX < platform.left || petCenterX > platform.right) {
			continue;
		}
		if (platform.top > groundTop + POSITION_EPSILON) {
			return undefined;
		}
		if (platform.isDefault && (!raised || platform.top > raised.top)) {
			raised = platform;
		}
	}
	return raised;
}

export function getChatPetFallDuration(distance: number, hasAnimatedPropeller = false): number {
	if (hasAnimatedPropeller) {
		return Math.abs(distance) / PROPELLER_FALL_SPEED * 1_000;
	}
	return Math.max(180, Math.min(700, Math.sqrt(Math.abs(distance)) * 20));
}

export function getChatPetThrowMaximumFallSpeed(hasAnimatedPropeller: boolean): number | undefined {
	return hasAnimatedPropeller ? PROPELLER_FALL_SPEED : undefined;
}

export function getChatPetVerticalOffset(hostTop: number, inputTop: number): number {
	return Math.max(0, Math.min(CHAT_PET_MAX_VERTICAL_OFFSET, inputTop - hostTop));
}

export function getChatPetPlatformTop(hostTop: number, inputTop: number, substantiveSurfaceTop?: number): number {
	if (substantiveSurfaceTop !== undefined && substantiveSurfaceTop <= inputTop) {
		return substantiveSurfaceTop;
	}
	return hostTop + getChatPetVerticalOffset(hostTop, inputTop);
}

export function getChatPetHorizontalPlatformTop(petCenterX: number, platformBounds: readonly Pick<DOMRect, 'height' | 'left' | 'right' | 'top' | 'width'>[]): number | undefined {
	for (const bounds of platformBounds) {
		if (bounds.width > 0 && bounds.height > 0 && petCenterX >= bounds.left && petCenterX <= bounds.right) {
			return bounds.top;
		}
	}
	return undefined;
}

/** Topmost surface showing above the input, else the input itself. */
export function getChatPetStackPlatform(container: HTMLElement, inputContainer: HTMLElement, startAfter?: Element): IChatPetPlatform {
	const inputBounds = inputContainer.getBoundingClientRect();
	let current = container;
	let previousElement = startAfter;
	while (true) {
		const children = Array.from(current.children);
		const startIndex = previousElement ? children.indexOf(previousElement) + 1 : 0;
		let nestedContainer: HTMLElement | undefined;
		for (let index = startIndex; index < children.length; index++) {
			const child = children[index];
			// The pet's own overlay spans the host, so it is never a platform.
			if (!dom.isHTMLElement(child) || child.classList.contains(CHAT_PET_OVERLAY_CLASS)) {
				continue;
			}
			if (child === inputContainer) {
				return { left: inputBounds.left, right: inputBounds.right, top: inputBounds.top, element: inputContainer, isDefault: true };
			}
			if (child.contains(inputContainer)) {
				nestedContainer = child;
				break;
			}
			const bounds = child.getBoundingClientRect();
			if (bounds.width > 0 && bounds.height > 0 && bounds.top <= inputBounds.top && child.checkVisibility({ checkVisibilityCSS: true })) {
				return { left: bounds.left, right: bounds.right, top: bounds.top, element: child, isDefault: true };
			}
		}
		if (!nestedContainer) {
			return { left: inputBounds.left, right: inputBounds.right, top: inputBounds.top, element: inputContainer, isDefault: true };
		}
		current = nestedContainer;
		previousElement = undefined;
	}
}

/** Top of the topmost surface showing above the input, else the input's own top. */
export function getChatPetStackPlatformTop(container: HTMLElement, inputContainer: HTMLElement, startAfter?: Element): number {
	return getChatPetStackPlatform(container, inputContainer, startAfter).top;
}

export function shouldPlaceChatPetSpeechBubbleLeft(state: ChatPetState | undefined, buttonRight: number, inputRight: number, scale = 1): boolean {
	return state === 'rendering' && buttonRight + CHAT_PET_SPEECH_BUBBLE_RIGHT_OVERHANG * scale > inputRight;
}

export function getChatPetWideSpriteHorizontalOffset(state: ChatPetState | undefined, facingDirection: ChatPetFacingDirection, buttonLeft: number, buttonRight: number, inputLeft: number, inputRight: number, scale = 1): number {
	const overhang = state === 'sleep' || state === 'waking'
		? CHAT_PET_SLEEP_RIGHT_OVERHANG
		: state === 'typing'
			? CHAT_PET_TYPING_RIGHT_OVERHANG
			: state === 'painting'
				? CHAT_PET_PAINTING_RIGHT_OVERHANG
				: state === 'buttonPress'
					? CHAT_PET_BUTTON_PRESS_RIGHT_OVERHANG
					: state === 'sing'
						? CHAT_PET_SING_RIGHT_OVERHANG
						: 0;
	if (overhang === 0) {
		return 0;
	}
	return facingDirection === 'left'
		? Math.max(0, overhang - (buttonLeft - inputLeft) / scale)
		: Math.min(0, (inputRight - buttonRight) / scale - overhang);
}

export function setChatPetWideLayerOffset(offset: number, layers: readonly HTMLElement[]): void {
	const translate = offset === 0 ? '' : `${offset}px`;
	for (const layer of layers) {
		layer.style.translate = translate;
	}
}

export class ChatPetHopController extends Disposable {

	private readonly _stepScheduler = this._register(new RunOnceScheduler(() => this._applyStep(), HOP_APEX_DELAY));
	private readonly _restScheduler = this._register(new RunOnceScheduler(() => this._beginHop(), HOP_REST_DELAY));
	private _direction = 0;
	private _heldUntil = 0;
	private _active = false;

	constructor(private readonly callbacks: {
		readonly onDirectionChange: (direction: number) => void;
		readonly onMove: (delta: number) => void;
		readonly onStart: () => void;
		readonly onReducedMotionStart: () => void;
		readonly onRequest: () => void;
	}) {
		super();
	}

	request(direction: number, motionReduced: boolean): void {
		this._direction = direction;
		this.callbacks.onDirectionChange(direction);
		this.callbacks.onRequest();
		if (motionReduced) {
			this.cancel();
			this.callbacks.onMove(direction * HOP_DISTANCE);
			this.callbacks.onReducedMotionStart();
			return;
		}
		this._heldUntil = Date.now() + HOP_HOLD_GRACE;
		if (!this._active) {
			this._beginHop();
		}
	}

	cancel(): void {
		this._active = false;
		this._direction = 0;
		this._heldUntil = 0;
		this._stepScheduler.cancel();
		this._restScheduler.cancel();
	}

	onAnimationComplete(): void {
		if (!this._active) {
			return;
		}
		if (Date.now() < this._heldUntil) {
			this._restScheduler.schedule();
		} else {
			this._active = false;
		}
	}

	private _beginHop(): void {
		this._active = true;
		this.callbacks.onStart();
		this._stepScheduler.schedule();
	}

	private _applyStep(): void {
		if (!this._active || this._direction === 0) {
			return;
		}
		this.callbacks.onMove(this._direction * HOP_DISTANCE);
	}
}

/** Returns the displayed size of a subagent pet at the given main pet scale. */
function getSubagentPetSize(scale: number): number {
	return CHAT_PET_DISPLAY_SIZE * SUBAGENT_PET_SCALE * scale;
}

/** Owns the appearance, animation and lifecycle of one subagent pet. */
class SubagentPet extends Disposable {
	/** Overlay element positioned at the pet's landing coordinates. */
	readonly element: HTMLElement;
	private readonly _canvas: HTMLCanvasElement;
	private readonly _image: HTMLImageElement;
	private readonly _eyes: HTMLElement;
	private readonly _sprite: ChatPetSpriteElement;
	/** Resources for the active pet or its disappearance effect. */
	private readonly _activity = this._register(new DisposableStore());
	private readonly _spriteAnimation = this._activity.add(new MutableDisposable<IDisposable>());
	private readonly _fallAnimation = this._activity.add(new MutableDisposable<IDisposable>());
	private readonly _accessoryListener = this._activity.add(new MutableDisposable<IDisposable>());
	private readonly _respawnTimer = this._activity.add(new RunOnceScheduler(() => this._advanceRespawn(), RESPAWN_EFFECT_REDUCED_MOTION_DURATION));
	private readonly _blinkController: ChatPetBlinkController;
	private _state: 'idle' | 'splat' = 'idle';
	/** Tracks relocation after the pet loses its supporting platform. */
	private _respawnPhase: 'none' | 'falling' | 'despawning' | 'respawning' = 'none';
	private _accessory: ReturnType<typeof getChatPetAccessory> | undefined;
	private _accessoryImage: HTMLImageElement | undefined;

	/** Creates a pet at the given overlay-relative landing position. */
	constructor(private readonly _host: SubagentPetHost, private _left: number, private _top: number) {
		super();
		const scale = SUBAGENT_PET_SCALE * _host.scale;
		const size = getSubagentPetSize(_host.scale);
		this.element = dom.append(_host.layer, dom.$('.chat-subagent-pet', { 'aria-hidden': 'true' }));
		this._register(toDisposable(() => this.element.remove()));
		this._register(_host.observeAnimationVisibility(this.element));
		this.element.style.left = `${this._left}px`;
		this.element.style.top = `${this._top}px`;
		this.element.style.transform = `scale(${scale})`;
		const distance = Math.max(0, _host.overlay.getBoundingClientRect().top + this._top + size);
		this._canvas = dom.append(this.element, dom.$('canvas.chat-subagent-pet-canvas')) as HTMLCanvasElement;
		this._canvas.width = CHAT_PET_SOURCE_SIZE;
		this._canvas.height = CHAT_PET_SOURCE_SIZE;
		this._eyes = this.element.appendChild(_host.eyes.cloneNode(true)) as HTMLElement;
		this._eyes.classList.remove('blink', 'blinking', 'bobbed');
		this._eyes.classList.add('tracking');
		for (const eye of this._eyes.children) {
			(eye.firstElementChild as HTMLElement | null)?.style.removeProperty('transform');
		}
		this._blinkController = this._activity.add(new ChatPetBlinkController(blinking => this._eyes.classList.toggle('blink', blinking), _host.random));
		this._activity.add(_host.onDidChangeAnimationVisibility(() => this.updateBlink()));
		const firstPupil = this._eyes.firstElementChild?.firstElementChild;
		if (firstPupil) {
			this._activity.add(dom.addDisposableListener(firstPupil, 'animationend', event => {
				if ((event as AnimationEvent).animationName === 'chat-pet-tall-eye-blink') {
					this._blinkController.onAnimationComplete();
				}
			}));
		}
		this.updateBlink();
		this._image = dom.append(this.element, dom.$('img.chat-pet-spritesheet')) as HTMLImageElement;
		this._image.alt = '';
		this._sprite = { container: this.element, canvas: this._canvas, image: this._image, color: _host.color };
		this._updateAccessory();
		this._activity.add(dom.addDisposableListener(this._image, 'load', () => this._onImageLoad()));
		this._setState('idle');
		if (!_host.motionReduced && distance > 0) {
			this._animateFall(this._top - distance, this._top);
		}
	}

	get left(): number { return this._left; }
	get top(): number { return this._top; }

	/** Updates the scale and overlay-relative top position. */
	setScale(scale: number, top: number): void {
		if (this._fallAnimation.value) {
			this.element.style.transform = `scale(${scale})`;
			this.fallTo(top, this._respawnPhase === 'falling');
			return;
		}
		this._top = top;
		this.element.style.top = `${this._top}px`;
		this.element.style.transform = `scale(${scale})`;
	}

	/** Returns whether the pet is being relocated. */
	isRespawning(): boolean { return this._respawnPhase !== 'none'; }

	/** Enables blinking only while the idle pet is visible. */
	updateBlink(): void {
		this._blinkController.setEnabled(this._respawnPhase === 'none' && this._state === 'idle' && this._host.enabled && !this._host.motionReduced && this._host.isAnimationVisible(this.element));
	}

	/** Applies changes to the shared color, motion, variant, and accessory. */
	updateAppearance(motionChanged: boolean, variantChanged: boolean, accessoryChanged: boolean): void {
		this._sprite.color = this._host.color;
		this._eyes.style.color = getChatPetEyeColor(this._host.color);
		if (accessoryChanged) {
			this._updateAccessory();
		}
		if (motionChanged || variantChanged) {
			if (this._host.motionReduced) {
				this._fallAnimation.clear();
				if (this._respawnPhase === 'falling') {
					this._respawnPhase = 'despawning';
				}
			}
			this._setState(this._host.motionReduced ? 'idle' : this._state);
		} else {
			this._sprite.redrawFrame?.();
		}
	}

	/** Falls to an overlay-relative position, optionally starting relocation on landing. */
	fallTo(top: number, respawn = false): void {
		const previousTop = this.element.getBoundingClientRect().top - this._host.overlay.getBoundingClientRect().top;
		const animateFall = !this._host.motionReduced && top > previousTop;
		this._respawnPhase = respawn ? (animateFall ? 'falling' : 'despawning') : 'none';
		this._fallAnimation.clear();
		this._top = top;
		this.element.style.top = `${top}px`;
		this._setState('idle');
		if (animateFall) {
			this._animateFall(previousTop, top);
		}
	}

	/** Plays the disappearance effect and releases the pet when it completes. */
	despawn(onComplete: () => void): void {
		this._activity.clear();
		this._image.remove();
		this._accessoryImage?.remove();
		this.element.classList.remove('chat-subagent-pet');
		this.element.classList.add('chat-subagent-pet-despawning');
		this._eyes.remove();
		const image = dom.append(this.element, dom.$('img.chat-pet-spritesheet')) as HTMLImageElement;
		image.alt = '';
		const sources = getRespawnSpriteSources(this._host.variant);
		const source = this._host.motionReduced ? sources.reducedMotion : sources.animated;
		const animation = this._activity.add(new MutableDisposable<IDisposable>());
		const sprite: ChatPetSpriteElement = { container: this.element, canvas: this._canvas, image, color: this._host.color };
		this._activity.add(dom.addDisposableListener(image, 'load', () => this._host.startAnimation(source, sprite, animation, onComplete, true)));
		this._activity.add(dom.addDisposableListener(image, 'error', onComplete));
		const targetWindow = dom.getWindow(this.element);
		const timer = targetWindow.setTimeout(onComplete, this._host.motionReduced ? RESPAWN_EFFECT_REDUCED_MOTION_DURATION : RESPAWN_EFFECT_DURATION);
		this._activity.add(toDisposable(() => targetWindow.clearTimeout(timer)));
		setChatPetImageSource(image, source.url);
	}

	private _getSpriteSource(): ChatPetSpriteSource {
		const sources = this._respawnPhase === 'despawning' || this._respawnPhase === 'respawning'
			? getRespawnSpriteSources(this._host.variant) : getChatPetSpriteSources(this._host.variant)[this._state];
		return this._host.motionReduced ? sources.reducedMotion : sources.animated;
	}

	private _setState(state: 'idle' | 'splat'): void {
		this._respawnTimer.cancel();
		this._spriteAnimation.clear();
		this._state = state;
		this.updateBlink();
		if (this._host.motionReduced) {
			this._eyes.classList.remove('bobbed');
		}
		setChatPetImageSource(this._image, this._getSpriteSource().url);
	}

	private _updateAccessory(): void {
		this._accessory = this._host.accessory ? getChatPetAccessory(this._host.accessory) : undefined;
		if (!this._accessory) {
			this._accessoryListener.clear();
			this._accessoryImage?.remove();
			this._accessoryImage = undefined;
		} else {
			if (!this._accessoryImage) {
				this._accessoryImage = dom.append(this.element, dom.$('img.chat-pet-spritesheet')) as HTMLImageElement;
				this._accessoryImage.alt = '';
				this._accessoryListener.value = dom.addDisposableListener(this._accessoryImage, 'load', () => this._sprite.redrawFrame?.());
			}
			setChatPetImageSource(this._accessoryImage, getChatPetAccessoryImageSource(this._accessory).url);
		}
	}

	private _onImageLoad(): void {
		if (this._respawnPhase === 'despawning' || this._respawnPhase === 'respawning') {
			this._eyes.classList.remove('tracking', 'bobbed');
			this._host.startAnimation(this._getSpriteSource(), this._sprite, this._spriteAnimation, () => this._advanceRespawn(), this._respawnPhase === 'despawning');
			// Relocation must finish even when its sprite is outside the viewport.
			this._respawnTimer.schedule(this._host.motionReduced ? RESPAWN_EFFECT_REDUCED_MOTION_DURATION : RESPAWN_EFFECT_DURATION);
			return;
		}
		if (this._state === 'splat' && this._host.motionReduced) {
			this._setState('idle');
			return;
		}
		const source = this._getSpriteSource();
		this._eyes.classList.toggle('tracking', this._state === 'idle');
		this._host.startAnimation(source, this._sprite, this._spriteAnimation, this._state === 'splat' ? () => this._setState('idle') : undefined, false, frameIndex => {
			this._eyes.classList.toggle('bobbed', this._state === 'idle' && !this._host.motionReduced && (source.accessoryRigFrame ?? frameIndex) >= 20);
		}, (context, frameIndex) => {
			if (this._accessoryImage?.complete && this._accessoryImage.naturalWidth > 0 && this._accessory) {
				drawChatPetComposite(context, this._image, this._accessoryImage, frameIndex, source.accessoryRigFrame ?? frameIndex, source.frameWidth, source.frameHeight ?? CHAT_PET_SOURCE_SIZE, 'right', this._state, source.fixedOrientationDecorations, true, this._accessory.eyeAccessoryMirrorsWithFacing !== false, this._accessory.coversAntennae === true, this._sprite.color);
				return true;
			}
			return false;
		});
	}

	private _animateFall(from: number, to: number): void {
		const fall = this.element.animate([{ top: `${from}px` }, { top: `${to}px` }], { duration: getChatPetFallDuration(to - from), easing: 'cubic-bezier(0.42, 0, 1, 1)' });
		this._fallAnimation.value = toDisposable(() => fall.cancel());
		fall.onfinish = () => {
			this._fallAnimation.clear();
			if (this._respawnPhase === 'falling') {
				this._respawnPhase = 'despawning';
				this._setState('idle');
			} else if (!this._host.motionReduced) {
				this._setState('splat');
			}
		};
	}

	/** Advances relocation from disappearance to reappearance and landing. */
	private _advanceRespawn(): void {
		const size = getSubagentPetSize(this._host.scale);
		const landing = this._host.getLanding(size);
		if (!landing) {
			this._host.hide(this);
			return;
		}
		if (this._respawnPhase === 'despawning') {
			const overlay = this._host.overlay.getBoundingClientRect();
			const input = this._host.getDragBounds();
			this._respawnPhase = 'respawning';
			this._left = Math.max(input.left - overlay.left, Math.min(this._left, input.right - overlay.left - size));
			this._top = this._host.getMovementBounds().top - overlay.top;
			this.element.style.left = `${this._left}px`;
			this.element.style.top = `${this._top}px`;
			this._setState('idle');
		} else if (this._respawnPhase === 'respawning') {
			this._left = landing.left;
			this.element.style.left = `${this._left}px`;
			this.fallTo(landing.top);
			this._host.scheduleResize();
		}
	}
}

export class ChatPetWidget extends Disposable {

	/** Active subagent pets keyed by request and tool call identity. */
	private readonly _subagentPets = new Map<string, SubagentPet>();
	/** Active subagent identities, including those waiting for an available pet slot. */
	private _activeSubagentIds: ReadonlySet<string> = new Set();
	/** Disappearing pets still occupy a slot until their effect finishes. */
	private _despawningSubagentPetCount = 0;
	/** Chat model currently supplying active subagents. */
	private _subagentPetModel: IChatModel | undefined;
	/** Resources for active subagent pets and their disappearance effects. */
	private readonly _subagentPetEffects = this._register(new DisposableStore());
	/** Coalesces bounds checks while the chat is resizing. */
	private readonly _subagentPetResizeScheduler = this._register(new RunOnceScheduler(() => this._reconcileSubagentPetResize(), 16));
	private readonly _subagentPetArrivalScheduler = this._register(new RunOnceScheduler(() => this._updateSubagentPets(this._activeSubagentIds, true), SUBAGENT_PET_ARRIVAL_DELAY));
	private readonly _subagentPetArrivalDelay: number;
	/** Overlay layer containing subagent pets. */
	private readonly _subagentPetLayer: HTMLElement;
	/** Shared widget services, initialized when the first subagent pet appears. */
	private _subagentPetHost: SubagentPetHost | undefined;
	private parent: HTMLElement;
	private dragBounds: HTMLElement;
	private movementBounds: HTMLElement;
	private readonly _host: ISettableObservable<IChatPetWidgetHost>;
	private readonly _isGeneratingImage = derived(this, reader => {
		const model = this._host.read(reader).model.read(reader);
		if (!model?.hasActiveRequest.read(reader)) {
			return false;
		}
		const response = model.lastRequestObs.read(reader)?.response;
		if (!response) {
			return false;
		}
		observableSignalFromEvent(this, response.onDidChange).read(reader);
		return response.response.value.some(part => {
			if (part.kind !== 'toolInvocation') {
				return false;
			}
			part.toolSpecificDataKind.read(reader);
			return isImageGenerationToolInProgress(part, part.state.read(reader));
		});
	});
	private readonly _hostLayoutDisposables = this._register(new MutableDisposable<DisposableStore>());
	private readonly _hostTransition = observableValue<ChatPetHostTransition | undefined>(this, undefined);
	private readonly _jumpGame = this._register(new MutableDisposable<ChatPetJumpGame>());
	private readonly _jumpGameExit = this._register(new MutableDisposable<IDisposable>());
	private readonly _jumpGameFallLayer = this._register(new MutableDisposable<IDisposable>());
	private readonly _jumpGameRetry = this._register(new MutableDisposable<ChatPetJumpGameRetry>());
	private _pendingJumpGameRetry: ChatPetJumpGameModel | undefined;
	private readonly _jumpGameActive = observableValue(this, false);
	private _jumpGameFacing: ChatPetFacingDirection = 'right';
	private readonly _hostPositionScheduler: dom.AnimationFrameScheduler;
	private _lastHostPosition: ChatPetHostPosition | undefined;
	private readonly _overlay: HTMLElement;
	private readonly _button: Button;
	private readonly _visual: HTMLElement;
	private readonly _bounceCounter: HTMLElement;
	private readonly _confettiAnchor: HTMLElement;
	private readonly _respawnEffect: ChatPetSpriteElement;
	private readonly _sprites: readonly ChatPetSpriteElement[];
	private readonly _speechBubble: ChatPetSpriteElement;
	private _speechBubbleState: 'rendering' | 'achievementUnlocked' | undefined;
	private _speechBubbleLeft = false;
	private readonly _eyes: HTMLElement;
	private readonly _propellerPoseContainer: HTMLElement;
	private readonly _propellerContainer: HTMLElement;
	private readonly _propeller: HTMLCanvasElement;
	private readonly _eyeAccessoryContainer: HTMLElement;
	private readonly _eyeAccessory: HTMLCanvasElement;
	private _eyeAccessoryVisible = false;
	private _eyeAccessoryFixedOrientation = false;
	private _eyeAccessoryDimensions: { readonly frameWidth: number; readonly frameHeight: number } | undefined;
	private _eyeAccessoryGazeOffset: readonly [number, number] = [0, 0];
	private _gazeDirection: readonly [number, number] | undefined;
	private _redrawEyeAccessory: (() => void) | undefined;
	private readonly _pupils: HTMLElement[] = [];
	private readonly _blinkController: ChatPetBlinkController;
	private readonly _facingController = new ChatPetFacingController();
	private readonly _directionChangeController = new ChatPetDirectionChangeController();
	private readonly _gazeScheduler: dom.AnimationFrameScheduler;
	private _dragOrigin: readonly [number, number] | undefined;
	private _dragPosition: readonly [number, number] | undefined;
	private readonly _animationVisibility = new Map<Element, boolean>();
	private readonly _animationObserver: IntersectionObserver | undefined;
	private readonly _onDidChangeAnimationVisibility = this._register(new Emitter<void>());
	private readonly _dragMonitor = this._register(new GlobalPointerMoveMonitor());
	private readonly _idleExpired = observableValue(this, false);
	private readonly _confirmationAttentionExpired = observableValue(this, false);
	private readonly _transientState = observableValue<ChatPetState | undefined>(this, undefined);
	private readonly _isDragging = observableValue(this, false);
	private readonly _isDead = observableValue(this, false);
	private readonly _idleScheduler = this._register(new RunOnceScheduler(() => this._idleExpired.set(true, undefined), CHAT_PET_IDLE_SLEEP_DELAY));
	private readonly _confirmationAttentionScheduler = this._register(new RunOnceScheduler(() => this._confirmationAttentionExpired.set(true, undefined), CHAT_PET_CONFIRMATION_ATTENTION_DURATION));
	private readonly _transientScheduler = this._register(new RunOnceScheduler(() => this._transientState.set(undefined, undefined), TRANSIENT_STATE_DURATION));
	private readonly _clickSuppressionScheduler = this._register(new RunOnceScheduler(() => this._suppressNextPointerClick = false, 0));
	private readonly _bounceResultScheduler = this._register(new RunOnceScheduler(() => this._resetBounceCount(), CHAT_PET_BOUNCE_RESULT_DURATION));
	private readonly _spriteAnimation = this._register(new MutableDisposable());
	private readonly _speechAnimation = this._register(new MutableDisposable());
	private readonly _respawnAnimation = this._register(new MutableDisposable());
	private readonly _throwAnimation = this._register(new MutableDisposable());
	private readonly _respawnEffectScheduler = this._register(new RunOnceScheduler(() => this._showRespawnEffect(), RESPAWN_EFFECT_DURATION));
	private readonly _respawnFallScheduler = this._register(new RunOnceScheduler(() => this._beginRespawnFall(), RESPAWN_EFFECT_DURATION));
	private readonly _hopController = this._register(new ChatPetHopController({
		onDirectionChange: direction => this._button.element.dataset.hopDirection = direction < 0 ? 'left' : 'right',
		onMove: delta => {
			this._setHorizontalPosition(this._getCurrentLeft() + delta);
			this._reconcileRestingPlatform();
		},
		onStart: () => {
			if (this._transientState.get() === 'jump') {
				this._renderState('jump', true);
			} else {
				this._transientState.set('jump', undefined);
			}
		},
		onReducedMotionStart: () => this._transientState.set('jump', undefined),
		onRequest: () => this._transientScheduler.schedule(HOP_IDLE_DEBOUNCE),
	}));
	private readonly _contextMenuActions = this._register(new MutableDisposable<DisposableStore>());
	private _cursorPosition: readonly [number, number] | undefined;
	private readonly _cursorSamples: ChatPetPointerSample[] = [];
	private _cursorContactingPet = false;
	private _mouseBounceArmed = false;
	private _mouseBounceAvailableAt = 0;
	private _bounceCount = 0;
	private _bounceResultVisible = false;
	private _throwBounceHandler: ((pointerX: number, pointerVelocity: ChatPetThrowVelocity, requireDescending: boolean, collisionMotion?: ChatPetThrowMotion) => boolean) | undefined;
	private _activeSprite: ChatPetSpriteElement | undefined;
	private _activeSource: ChatPetSpriteSource | undefined;
	private _pendingRender: ChatPetPendingRender | undefined;
	private _pendingAccessorySwitch: ChatPetPendingAccessorySwitch | undefined;
	private _renderGeneration = 0;
	private _accessoryGeneration = 0;
	private _activeFrameIndex = 0;
	private _redrawActiveFrame: ((frameIndex?: number) => void) | undefined;
	private readonly _failedAccessorySources = new Set<string>();
	private _renderedState: ChatPetState | undefined;
	private _motionReduced = false;
	private _enabled = false;
	private _busy = false;
	private _enablementInitialized = false;
	private _positionInitialized = false;
	private _hasCustomPosition = false;
	private _horizontalAnchor: ChatPetHorizontalAnchor | undefined;
	private _suppressNextPointerClick = false;
	private _contextMenuVisible = false;
	private _lastClickInteraction: ChatPetClickInteraction | undefined;
	private _restingPlatform: IChatPetPlatform | undefined;
	private _fallThroughPlatform: HTMLElement | undefined;
	private _throwWallImpact: ChatPetWall | undefined;
	private _throwGeometryDirty = false;
	/** Whether a fall began while layout could still move the host, and the pet with it, before the first frame. */
	private _throwGeometryUnsettled = false;
	private _deathPosition: readonly [number, number] | undefined;
	private _respawnPhase: 'none' | 'despawning' | 'respawning' | 'falling' = 'none';
	private _respawnPosition: readonly [number, number] | undefined;
	private readonly _resizeObserver: dom.DisposableResizeObserver;
	private _variant: ChatPetVariant;
	private _color: ChatPetColor;
	private _selectedAccessory: ChatPetAccessoryId | undefined;
	private _scale = 1;
	private readonly _random: () => number;

	constructor(
		host: IChatPetWidgetHost,
		options: {
			readonly resizeObserverCtor?: typeof ResizeObserver;
			readonly intersectionObserverCtor?: typeof IntersectionObserver;
			readonly random?: () => number;
			readonly subagentPetArrivalDelay?: number;
		} | undefined,
		@IChatPetService private readonly chatPetService: IChatPetService,
		@IAccessibilityService private readonly accessibilityService: IAccessibilityService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
		@ICommandService private readonly commandService: ICommandService,
		@ILogService private readonly logService: ILogService,
		@IHostService private readonly hostService: IHostService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
	) {
		super();
		this._random = options?.random ?? Math.random;
		this._subagentPetArrivalDelay = options?.subagentPetArrivalDelay ?? SUBAGENT_PET_ARRIVAL_DELAY;

		this.parent = host.parent;
		this.dragBounds = host.dragBounds;
		this.movementBounds = host.movementBounds;
		this._host = observableValue(this, host);
		this._register(toDisposable(() => this._clearPlatformOccupation()));
		this._color = this.chatPetService.color.get();
		this._variant = getChatPetColorVariant(this._color);
		this._selectedAccessory = this.chatPetService.selectedAccessory.get();
		this.parent.classList.add('chat-pet-host');
		this._overlay = dom.$(`.${CHAT_PET_OVERLAY_CLASS}`);
		this.parent.prepend(this._overlay);
		this._subagentPetLayer = dom.append(this._overlay, dom.$('.chat-subagent-pet-layer'));
		this._register(toDisposable(() => {
			this.parent.classList.remove('chat-pet-host');
			this._overlay.remove();
		}));
		this._button = this._register(new Button(this._overlay, {
			ariaLabel: this._getAriaLabel(false),
		}));
		this._button.element.classList.add('chat-pet-button');
		this._button.element.dataset.facing = this._facingController.direction;
		this._hostPositionScheduler = this._register(new dom.AnimationFrameScheduler(this._button.element, () => {
			if (this._hostTransition.get()?.phase === 'pending') {
				this._startHostTransition();
			} else if (!this._hostTransition.get()) {
				this._lastHostPosition = this._getHostPosition() ?? this._lastHostPosition;
			}
		}));
		this._visual = dom.append(this._button.element, dom.$('.chat-pet-visual'));
		this._bounceCounter = dom.append(this._overlay, dom.$('span.chat-pet-bounce-counter.hidden', { 'aria-hidden': 'true' }));
		this._confettiAnchor = dom.append(this._overlay, dom.$('.chat-pet-confetti-anchor', { 'aria-hidden': 'true' }));
		const respawnEffectCanvas = dom.append(this._overlay, dom.$('canvas.chat-pet-canvas.chat-pet-respawn-effect.hidden')) as HTMLCanvasElement;
		respawnEffectCanvas.width = CHAT_PET_SOURCE_SIZE;
		respawnEffectCanvas.height = CHAT_PET_SOURCE_SIZE;
		respawnEffectCanvas.setAttribute('aria-hidden', 'true');
		const respawnEffectImage = dom.append(this._overlay, dom.$('img.chat-pet-spritesheet')) as HTMLImageElement;
		respawnEffectImage.alt = '';
		respawnEffectImage.setAttribute('aria-hidden', 'true');
		this._respawnEffect = { container: respawnEffectCanvas, image: respawnEffectImage, canvas: respawnEffectCanvas, color: this._color };
		this._register(dom.addDisposableListener(respawnEffectImage, 'load', () => this._startRespawnEffectAnimation()));
		this._register(dom.addDisposableListener(respawnEffectImage, 'error', () => {
			this.logService.error(`[ChatPetWidget] Failed to load respawn sprite: ${respawnEffectImage.getAttribute('src')}`);
			respawnEffectImage.removeAttribute('src');
			const phase = this._hostTransition.get()?.phase;
			if (phase === 'despawning' || phase === 'respawning') {
				this._finishHostTransition();
			}
		}));
		this._sprites = [0, 1].map(() => {
			const container = dom.append(this._visual, dom.$('.chat-pet-sprite.hidden'));
			const canvas = dom.append(container, dom.$('canvas.chat-pet-canvas')) as HTMLCanvasElement;
			canvas.width = CHAT_PET_SOURCE_SIZE;
			canvas.height = CHAT_PET_SOURCE_SIZE;
			canvas.setAttribute('aria-hidden', 'true');
			const image = dom.append(container, dom.$('img.chat-pet-spritesheet')) as HTMLImageElement;
			image.alt = '';
			image.setAttribute('aria-hidden', 'true');
			const accessoryImages = [0, 1].map(() => {
				const accessoryImage = dom.append(container, dom.$('img.chat-pet-spritesheet')) as HTMLImageElement;
				accessoryImage.alt = '';
				accessoryImage.setAttribute('aria-hidden', 'true');
				return accessoryImage;
			});
			const sprite: ChatPetSpriteElement = { container, image, accessoryImages, canvas, color: this._color };
			this._register(dom.addDisposableListener(image, 'load', () => this._onBodyImageLoad(sprite)));
			this._register(dom.addDisposableListener(image, 'error', () => this._onBodyImageError(sprite)));
			for (const accessoryImage of accessoryImages) {
				this._register(dom.addDisposableListener(accessoryImage, 'load', () => this._onAccessoryImageLoad(sprite, accessoryImage)));
				this._register(dom.addDisposableListener(accessoryImage, 'error', () => this._onAccessoryImageError(sprite, accessoryImage)));
			}
			return sprite;
		});
		this._eyes = dom.append(this._visual, dom.$('.chat-pet-eyes'));
		this._eyes.style.color = getChatPetEyeColor(this._color);
		this._eyes.setAttribute('aria-hidden', 'true');
		for (const side of ['left', 'right']) {
			const eye = dom.append(this._eyes, dom.$(`.chat-pet-eye.${side}`));
			this._pupils.push(dom.append(eye, dom.$('.chat-pet-pupil')));
		}
		this._propellerPoseContainer = dom.append(this._visual, dom.$('.chat-pet-propeller-pose', { 'aria-hidden': 'true' }));
		this._propellerContainer = dom.append(this._propellerPoseContainer, dom.$('.chat-pet-propeller.hidden'));
		this._propeller = dom.append(this._propellerContainer, dom.$('canvas.chat-pet-propeller-canvas')) as HTMLCanvasElement;
		this._propeller.width = CHAT_PET_SOURCE_SIZE;
		this._propeller.height = CHAT_PET_SOURCE_SIZE;
		this._blinkController = this._register(new ChatPetBlinkController(blinking => this._eyes.classList.toggle('blink', blinking)));
		const targetDocument = dom.getWindow(this._button.element).document;
		this._register(dom.addDisposableListener(targetDocument, 'visibilitychange', () => this._updateAnimationVisibility()));
		this._eyeAccessoryContainer = dom.append(this._visual, dom.$('.chat-pet-eye-accessory.hidden'));
		this._eyeAccessory = dom.append(this._eyeAccessoryContainer, dom.$('canvas.chat-pet-eye-accessory-canvas')) as HTMLCanvasElement;
		this._eyeAccessory.width = CHAT_PET_SOURCE_SIZE;
		this._eyeAccessory.height = CHAT_PET_SOURCE_SIZE;
		this._eyeAccessory.setAttribute('aria-hidden', 'true');
		const speechBubbleContainer = dom.append(this._visual, dom.$('.chat-pet-speech-bubble.hidden'));
		const speechBubbleCanvas = dom.append(speechBubbleContainer, dom.$('canvas.chat-pet-canvas.chat-pet-speech-canvas')) as HTMLCanvasElement;
		speechBubbleCanvas.width = CHAT_PET_SOURCE_SIZE;
		speechBubbleCanvas.height = CHAT_PET_SOURCE_SIZE;
		speechBubbleCanvas.setAttribute('aria-hidden', 'true');
		const speechBubbleImage = dom.append(speechBubbleContainer, dom.$('img.chat-pet-spritesheet')) as HTMLImageElement;
		speechBubbleImage.alt = '';
		speechBubbleImage.setAttribute('aria-hidden', 'true');
		this._speechBubble = { container: speechBubbleContainer, image: speechBubbleImage, canvas: speechBubbleCanvas, color: this._color };
		this._resizeObserver = this._register(new dom.DisposableResizeObserver('ChatPetWidget.dragBounds', () => this._handleHostLayoutChange(), dom.getWindow(this._button.element), { resizeObserverCtor: options?.resizeObserverCtor }));
		this._observeHost(host);
		if (this._getHorizontalBounds() !== undefined) {
			this._restoreHorizontalPosition();
			this._setInitialVerticalPosition();
			this._updateSpeechBubblePosition();
		}
		this._register(dom.addDisposableListener(speechBubbleImage, 'load', () => this._updateSpeechBubble(this._renderedState, true)));
		this._gazeScheduler = this._register(new dom.AnimationFrameScheduler(this._button.element, () => this._updateGaze()));
		const IntersectionObserverCtor = options?.intersectionObserverCtor ?? dom.getWindow(this._button.element).IntersectionObserver;
		if (typeof IntersectionObserverCtor === 'function') {
			const observer = new IntersectionObserverCtor(entries => {
				if (this._store.isDisposed) {
					return;
				}
				for (const entry of entries) {
					if (this._animationVisibility.has(entry.target)) {
						this._animationVisibility.set(entry.target, entry.isIntersecting && entry.boundingClientRect.width > 0 && entry.boundingClientRect.height > 0);
					}
				}
				this._updateAnimationVisibility();
			});
			this._animationObserver = observer;
			this._register(toDisposable(() => {
				observer.disconnect();
				this._animationVisibility.clear();
			}));
			for (const element of [this._visual, ...this._sprites.map(sprite => sprite.container), this._speechBubble.container, this._respawnEffect.container]) {
				this._register(this._observeAnimationVisibility(element));
			}
		}
		this._register(dom.addDisposableListener(dom.getWindow(this._button.element).document, dom.EventType.POINTER_MOVE, (event: PointerEvent) => {
			if (!this._enabled || this._jumpGameActive.get() || !this._isAnimationVisible(this._visual)) {
				return;
			}
			this._trackCursor(event);
			if (this._enabled && doesChatPetStateTrackCursor(this._renderedState)) {
				this._gazeScheduler.schedule();
			}
		}));
		const onAnimationComplete = (event: AnimationEvent) => {
			if (event.animationName === 'chat-pet-enter') {
				this._button.element.classList.remove('entering');
				this._rememberHostPosition();
			} else if (event.animationName === 'chat-pet-surface-jump' && event.target === this._button.element) {
				this._finishSurfaceJump();
				this._rememberHostPosition();
			} else if (event.animationName === 'chat-pet-exit' && !this._enabled) {
				this._finishDisable();
			} else if (event.animationName === 'chat-pet-yapping-fall' && !this._isDragging.get() && event.target === this._activeSprite?.container && this._button.element.dataset.state === 'yapping') {
				this._transientState.set('yappingMouthOpen', undefined);
			} else if ((event.animationName === 'chat-pet-eye-blink' || event.animationName === 'chat-pet-tall-eye-blink') && event.target === this._pupils[0]) {
				this._blinkController.onAnimationComplete();
			}
		};
		this._register(dom.addDisposableListener(this._button.element, dom.EventType.ANIMATION_END, onAnimationComplete));
		this._register(dom.addDisposableListener(this._button.element, 'animationcancel', onAnimationComplete));
		const onTransitionComplete = (event: TransitionEvent) => {
			if (event.target === this._button.element && event.propertyName === 'top' && this._button.element.classList.contains('falling')) {
				if (event.type === 'transitioncancel' && this._hostTransition.get()) {
					return;
				}
				this._finishHostTransition(true);
			}
		};
		this._register(dom.addDisposableListener(this._button.element, 'transitionend', onTransitionComplete));
		this._register(dom.addDisposableListener(this._button.element, 'transitioncancel', onTransitionComplete));
		this._register(dom.addDisposableListener(this._button.element, dom.EventType.POINTER_DOWN, event => this._startDrag(event)));
		this._register(dom.addDisposableListener(this._button.element, dom.EventType.KEY_DOWN, event => this._onKeyDown(event)));
		this._register(dom.addDisposableListener(this._button.element, dom.EventType.CONTEXT_MENU, event => {
			if (!this._enabled) {
				return;
			}
			this._stopJumpGame('restore');
			this._dismissBounceResult();
			dom.EventHelper.stop(event, true);
			this._showContextMenu(event);
		}));
		this._register(autorun(reader => {
			const currentHost = this._host.read(reader);
			reader.store.add(currentHost.inputChanged(() => {
				this._stopJumpGame('blur');
				if (this._enabled) {
					this._wake();
				}
			}));
		}));

		this._register(this._button.onDidClick(e => {
			dom.EventHelper.stop(e, true);
			if (this._isDragging.get() || this._jumpGameActive.get()) {
				return;
			}
			this._dragMonitor.stopMonitoring(false);
			if (this._hostTransition.get()) {
				return;
			}
			if (this._isAirborne()) {
				if (e.type === dom.EventType.KEY_DOWN) {
					const bounds = this._button.element.getBoundingClientRect();
					this._bounceAirbornePet(bounds.left + bounds.width / 2, { x: 0, y: 0 });
				}
				return;
			}
			if (this._contextMenuVisible) {
				return;
			}

			if (this._suppressNextPointerClick && e.type !== dom.EventType.KEY_DOWN) {
				this._suppressNextPointerClick = false;
				this._clickSuppressionScheduler.cancel();
				return;
			}
			if (this._transientState.get() === 'achievementUnlocked') {
				this._transientScheduler.cancel();
				this._transientState.set(undefined, undefined);
				void this.commandService.executeCommand(CHAT_PET_OPEN_ACHIEVEMENTS_COMMAND_ID);
				return;
			}
			const wasSleeping = this._idleExpired.get() || this._renderedState === 'sleep';
			if (wasSleeping) {
				this._wake();
			}
			if (wasSleeping || this._transientState.get() === 'waking') {
				status(localize('chatPet.wokeUp', "The VS Code pet woke up"));
				return;
			}
			this._dismissJumpGameRetry();
			if (this._tryStartJumpGame()) {
				return;
			}
			const interaction = getChatPetClickInteraction(Math.random(), this._lastClickInteraction);
			this._lastClickInteraction = interaction;
			this._showTransientState(interaction);
			switch (interaction) {
				case 'buttonPress':
					status(localize('chatPet.pressedButton', "The VS Code pet pressed its button"));
					break;
				case 'complete':
					status(localize('chatPet.spun', "The VS Code pet did a rare spin"));
					break;
				case 'love':
					status(localize('chatPet.loved', "The VS Code pet feels loved"));
					break;
				case 'cool':
					status(localize('chatPet.cool', "The VS Code pet put on sunglasses"));
					break;
				case 'yapping':
					status(localize('chatPet.yapping', "The VS Code pet is yapping"));
					break;
				case 'sing':
					status(localize('chatPet.singing', "The VS Code pet is singing"));
					break;
				case 'speechless':
					status(localize('chatPet.speechless', "The VS Code pet is speechless"));
					break;
				case 'worry':
					status(localize('chatPet.worried', "The VS Code pet is worried"));
					break;
			}
		}));
		this._register(this.chatPetService.onDidUnlockAchievement(id => {
			if (!this._enabled || !this.hostService.hasFocus || this._isDead.get()) {
				return;
			}
			this._stopJumpGame('restore');
			this._showTransientState('achievementUnlocked', false);
			status(localize('chatPet.achievement.unlockedStatus', "Achievement unlocked: {0}. Activate the VS Code pet to view achievements.", getChatPetAchievement(id).title));
		}));

		const motionReduced = observableFromEvent(this, this.accessibilityService.onDidChangeReducedMotion, () => this.accessibilityService.isMotionReduced());
		const targetWindow = dom.getWindow(this._button.element);
		const targetWindowId = dom.getWindowId(targetWindow);
		const windowActive = observableValue(this, isChatPetWindowActive(dom.getWindowId(dom.getActiveWindow()), targetWindowId));
		const ownershipChannel = this._register(new BroadcastDataChannel<{ readonly windowId: number }>(CHAT_PET_WINDOW_OWNERSHIP_CHANNEL));
		this._register(ownershipChannel.onDidReceiveData(({ windowId }) => {
			windowActive.set(isChatPetWindowActive(windowId, targetWindowId), undefined);
		}));
		const claimWindowOwnership = () => {
			windowActive.set(true, undefined);
			ownershipChannel.postData({ windowId: targetWindowId });
		};
		this._register(dom.addDisposableListener(targetWindow, dom.EventType.FOCUS, claimWindowOwnership));
		this._register(this.hostService.onDidChangeActiveWindow(windowId => {
			if (isChatPetWindowActive(windowId, targetWindowId)) {
				claimWindowOwnership();
			} else {
				windowActive.set(false, undefined);
			}
		}));
		if (shouldClaimChatPetWindowOnConstruction(windowActive.get(), targetWindow.document.hasFocus())) {
			claimWindowOwnership();
		}
		this._register(autorun(reader => {
			const wasMotionReduced = this._motionReduced;
			this._motionReduced = motionReduced.read(reader);
			if (this._motionReduced) {
				this._blinkController.setEnabled(false);
				this._endSurfaceJump();
				this._jumpGame.value?.finishFadeIn();
				this._jumpGameExit.clear();
			}
			if (!wasMotionReduced && this._motionReduced && this._button.element.classList.contains('throwing')) {
				this._finishThrow();
			}
			const serviceEnabled = this.chatPetService.enabled.read(reader);
			const isWindowActive = windowActive.read(reader);
			const scale = this.chatPetService.scale.read(reader);
			if (scale !== this._scale) {
				this._setScale(scale);
			}
			const enabled = isChatPetVisible(serviceEnabled, isWindowActive);
			const color = this.chatPetService.color.read(reader);
			const colorChanged = color !== this._color;
			this._color = color;
			const variant = getChatPetColorVariant(color);
			const variantChanged = variant !== this._variant;
			this._variant = variant;
			if (colorChanged && (!variantChanged || color.startsWith('#'))) {
				this._eyes.style.color = getChatPetEyeColor(color);
				for (const sprite of [this._activeSprite, this._speechBubble, this._respawnEffect]) {
					if (sprite) {
						sprite.color = color;
						sprite.redrawFrame?.();
					}
				}
			}
			const selectedAccessory = this.chatPetService.selectedAccessory.read(reader);
			const accessoryChanged = selectedAccessory !== this._selectedAccessory;
			this._selectedAccessory = selectedAccessory;
			this._button.element.dataset.propeller = String(this._hasAnimatedPropeller());
			if (accessoryChanged) {
				this._switchAccessory(selectedAccessory);
			}
			const isDead = this._isDead.read(reader);
			const currentHost = this._host.read(reader);
			const chatModel = currentHost.model.read(reader);
			const request = chatModel?.lastRequestObs.read(reader);
			const needsInput = !!request?.response?.isPendingConfirmation.read(reader);
			let confirmationAttentionExpired = this._confirmationAttentionExpired.read(reader);
			if (!needsInput) {
				this._confirmationAttentionScheduler.cancel();
				if (confirmationAttentionExpired) {
					confirmationAttentionExpired = false;
					this._confirmationAttentionExpired.set(false, undefined);
				}
			} else if (!confirmationAttentionExpired && !this._confirmationAttentionScheduler.isScheduled()) {
				this._confirmationAttentionScheduler.schedule();
			}
			const hasActiveRequest = chatModel?.hasActiveRequest.read(reader) ?? false;
			const isGeneratingImage = enabled && this._isGeneratingImage.read(reader);
			const inputHasContent = currentHost.hasInput.read(reader);
			this._busy = hasActiveRequest || needsInput;
			if (!enabled || this._busy || inputHasContent) {
				this._dismissJumpGameRetry();
			}
			const jumpGameActive = this._jumpGameActive.read(reader);
			if (jumpGameActive && (!enabled || this._busy)) {
				this._stopJumpGame(enabled ? 'blur' : 'immediate');
			}
			let idleExpired = this._idleExpired.read(reader);
			let transientState = this._transientState.read(reader);
			if (!this._jumpGame.value) {
				this._button.setAriaLabel(this._getAriaLabel(transientState === 'achievementUnlocked', isGeneratingImage && !needsInput));
			}
			const isDragging = this._isDragging.read(reader);
			const hostTransition = this._hostTransition.read(reader);

			if (!this._enablementInitialized || enabled !== this._enabled) {
				const wasInitialized = this._enablementInitialized;
				this._enablementInitialized = true;
				this._enabled = enabled;
				this._observeHost(this._host.read(undefined));
				if (enabled) {
					if (isDead) {
						this._showRespawnSequence();
					} else {
						this._startEnableAnimation();
					}
				} else if (wasInitialized) {
					if (serviceEnabled && !isWindowActive) {
						this._finishDisable();
					} else {
						this._startDisableAnimation();
					}
				} else {
					this._finishDisable();
				}
			}
			for (const subagentPet of this._subagentPets.values()) {
				subagentPet.updateBlink();
				if (enabled && (wasMotionReduced !== this._motionReduced || colorChanged || accessoryChanged)) {
					subagentPet.updateAppearance(wasMotionReduced !== this._motionReduced, variantChanged, accessoryChanged);
				}
			}

			if (!enabled) {
				this._subagentPetResizeScheduler.cancel();
				this._subagentPetArrivalScheduler.cancel();
				this._activeSubagentIds = new Set();
				this._despawningSubagentPetCount = 0;
				this._subagentPets.clear();
				this._subagentPetEffects.clear();
				this._hopController.cancel();
				this._idleScheduler.cancel();
				this._transientScheduler.cancel();
				if (transientState !== undefined) {
					this._transientState.set(undefined, undefined);
				}
				if (this._motionReduced) {
					this._finishDisable();
				}
				return;
			}

			if (isDead) {
				this._hopController.cancel();
				this._idleScheduler.cancel();
				this._transientScheduler.cancel();
				this._showRespawnSequence();
				return;
			}

			if (hostTransition) {
				if (this._motionReduced) {
					this._finishHostTransition();
				} else {
					this._idleScheduler.cancel();
				}
				return;
			}

			if (this._jumpGame.value) {
				this._idleScheduler.cancel();
				return;
			}

			if (this._busy) {
				this._idleScheduler.cancel();
				if (idleExpired) {
					idleExpired = false;
					this._idleExpired.set(false, undefined);
					transientState = this._beginWakeAnimation() ?? transientState;
				}
			} else if (!idleExpired && !this._idleScheduler.isScheduled()) {
				this._idleScheduler.schedule();
			}

			const baseState = getChatPetBaseState(hasActiveRequest, needsInput, confirmationAttentionExpired, inputHasContent, idleExpired, isGeneratingImage);
			if (isChatPetYapState(transientState) && baseState !== 'idle') {
				transientState = undefined;
				this._transientState.set(undefined, undefined);
			}
			const renderedState = getChatPetRenderedState(baseState, transientState, isDragging);
			if (shouldDismissChatPetBounceResult(renderedState)) {
				this._dismissBounceResult();
			}
			if (renderedState !== 'jump' || this._motionReduced) {
				this._hopController.cancel();
			}
			this._renderState(renderedState, variantChanged, isDragging);
		}));

		this._register(autorun(reader => {
			const enabled = isChatPetVisible(this.chatPetService.enabled.read(reader), windowActive.read(reader));
			const model = this._host.read(reader).model.read(reader);
			if (model !== this._subagentPetModel) {
				this._subagentPetArrivalScheduler.cancel();
				this._updateSubagentPets(new Set());
				this._subagentPetModel = model;
			}
			if (!enabled || !model) {
				return;
			}
			observableSignalFromEvent(this, Event.filter(model.onDidChange, e => e.kind === 'initialize' || e.kind === 'addRequest' || e.kind === 'removeRequest' || e.kind === 'addResponse')).read(reader);
			const activeSubagentIds = new Set<string>();
			let initializing = true;
			for (const request of model.getRequests()) {
				const response = request.response;
				if (!response) {
					continue;
				}
				let previousResponseSubagentIds = new Set<string>();
				reader.store.add(autorun(responseReader => {
					observableSignalFromEvent(this, response.onDidChange).read(responseReader);
					const responseSubagentIds = new Set<string>();
					for (const part of response.response.value) {
						if (part.kind !== 'toolInvocation') {
							continue;
						}
						part.toolSpecificDataKind.read(responseReader);
						const data = part.toolSpecificData;
						if (data?.kind === 'subagent') {
							// Metadata updates also notify through the tool state.
							part.state.read(responseReader);
						}
						if (data?.kind === 'subagent' && data.presentation !== 'phase' && data.hasStarted !== false && (getSubagentIsActive(data) ?? !IChatToolInvocation.isComplete(part, responseReader))) {
							responseSubagentIds.add(JSON.stringify([request.id, part.toolCallId]));
						}
					}
					// Keep unchanged IDs in place to preserve waiting order for available pet slots.
					let changed = false;
					for (const id of previousResponseSubagentIds) {
						if (!responseSubagentIds.has(id)) {
							activeSubagentIds.delete(id);
							changed = true;
						}
					}
					for (const id of responseSubagentIds) {
						if (!previousResponseSubagentIds.has(id)) {
							activeSubagentIds.add(id);
							changed = true;
						}
					}
					if (!changed) {
						return;
					}
					previousResponseSubagentIds = responseSubagentIds;
					if (!initializing) {
						this._updateSubagentPets(activeSubagentIds);
					}
				}));
			}
			initializing = false;
			// Preserve the order of surviving identities when the request list changes.
			const orderedIds = new Set([...this._activeSubagentIds].filter(id => activeSubagentIds.has(id)));
			for (const id of activeSubagentIds) {
				orderedIds.add(id);
			}
			activeSubagentIds.clear();
			for (const id of orderedIds) {
				activeSubagentIds.add(id);
			}
			this._updateSubagentPets(activeSubagentIds);
		}));

		this._register(autorun(reader => {
			const chatModel = this._host.read(reader).model.read(reader);
			const response = chatModel?.lastRequestObs.read(reader)?.response;
			if (!response) {
				return;
			}
			reader.store.add(response.onDidChange(e => {
				if (e.reason === 'completedRequest' && !response.isCanceled) {
					this._showTransientState('buttonPress');
				}
			}));
		}));
	}

	get jumpGame(): ChatPetJumpGame | undefined {
		return this._jumpGame.value;
	}

	private _getJumpGamePlatform(): IChatPetPlatform | undefined {
		return this._getPlatforms().find(platform => platform.supportsJumpGame && platform.element?.checkVisibility({ checkVisibilityCSS: true }));
	}

	private _tryStartJumpGame(platform = this._restingPlatform, retryModel?: ChatPetJumpGameModel): boolean {
		if (!platform?.supportsJumpGame || !platform.element || this._busy || !this._enabled || this._jumpGame.value
			|| this._isDead.get() || this._isDragging.get() || this._isAirborne()) {
			return false;
		}
		const bounds = this.movementBounds.getBoundingClientRect();
		const size = this._getDisplaySize();
		if (bounds.width < size * 2 || bounds.height < size + 80 || !platform.element.checkVisibility({ checkVisibilityCSS: true })) {
			return false;
		}
		this._dismissJumpGameRetry();
		this._hopController.cancel();
		this._endSurfaceJump();
		// The crouch reuses the jump sprite, but must face the game's aim rather than the last normal hop.
		delete this._button.element.dataset.hopDirection;
		if (platform.element !== this._restingPlatform?.element) {
			const overlayBounds = this._overlay.getBoundingClientRect();
			this._setHorizontalPosition((platform.left + platform.right - size) / 2 - overlayBounds.left);
			this._setRestingPlatform(platform);
		}
		this._idleScheduler.cancel();
		this._transientScheduler.cancel();
		this._hostPositionScheduler.cancel();
		this._gazeScheduler.cancel();
		this._blinkController.setEnabled(false);
		for (const pupil of this._pupils) {
			pupil.style.transform = '';
		}
		this._dismissBounceResult();
		this._button.element.classList.remove('entering');
		this._jumpGameExit.clear();
		this._jumpGameFacing = this._facingController.direction;
		this._clearPlatformOccupation();
		retryModel?.resetToCheckpoint();
		this._jumpGame.value = this.instantiationService.createInstance(ChatPetJumpGame, this._overlay, this._button.element, {
			bounds: this.movementBounds,
			platform: platform.element,
			motionReduced: this._motionReduced,
			model: retryModel,
			onRender: (airborne, direction, charge) => {
				if (direction !== 0) {
					this._setFacingDirection(direction < 0 ? 'left' : 'right');
				}
				const frameIndex = !airborne && charge > 0 ? this._motionReduced || charge < 0.5 ? 1 : 4 : undefined;
				const state = airborne ? 'falling' : frameIndex !== undefined ? 'jump' : 'idle';
				const sources = getChatPetSpriteSources(this._variant)[state];
				const source = frameIndex !== undefined ? sources.animated : sources.reducedMotion;
				if (this._renderedState !== state || this._activeSource?.url !== source.url || frameIndex !== undefined && this._activeFrameIndex !== frameIndex) {
					this._renderState(state, false, true, frameIndex);
				}
			},
			onExit: reason => this._stopJumpGame(reason === 'cancel' ? 'immediate' : reason),
		});
		transaction(tx => {
			this._idleExpired.set(false, tx);
			this._transientState.set(undefined, tx);
			this._jumpGameActive.set(true, tx);
		});
		return true;
	}

	private _stopJumpGame(reason: 'escape' | 'fall' | 'blur' | 'restore' | 'immediate'): void {
		this._dismissJumpGameRetry();
		const game = this._jumpGame.value;
		if (reason === 'immediate') {
			this._jumpGameExit.clear();
			this._jumpGameFallLayer.clear();
		}
		if (!game) {
			return;
		}
		const shouldFall = reason === 'fall' || reason === 'blur';
		this._pendingJumpGameRetry = shouldFall ? game.model : undefined;
		const position = this._button.element.getBoundingClientRect();
		const facing = this._facingController.direction;
		if (reason !== 'immediate') {
			this._jumpGameExit.value = game.fadeOut(this._motionReduced);
		}
		this._jumpGame.clear();
		this._setFacingDirection(shouldFall ? facing : this._jumpGameFacing);
		transaction(tx => {
			this._jumpGameActive.set(false, tx);
			if (shouldFall) {
				// Drop through the welcome perch that the disappearing game platform replaced.
				this._fallThroughPlatform = this._restingPlatform?.element;
				(this.parent.closest('.monaco-workbench') ?? dom.getWindow(this.parent).document.body).appendChild(this._overlay);
				this._overlay.classList.add('relocating');
				this._jumpGameFallLayer.value = toDisposable(() => {
					const position = this._button.element.getBoundingClientRect();
					this._overlay.classList.remove('relocating');
					this.parent.prepend(this._overlay);
					const overlayBounds = this._overlay.getBoundingClientRect();
					this._setThrowPosition(position.left - overlayBounds.left, position.top - overlayBounds.top);
				});
				const overlayBounds = this._overlay.getBoundingClientRect();
				this._setThrowPosition(position.left - overlayBounds.left, position.top - overlayBounds.top);
				this._beginFall();
			} else {
				this._updateRestingPosition();
			}
		});
		this._wake();
		if (reason === 'escape') {
			this._button.element.focus({ preventScroll: true });
			status(localize('chatPet.jump.ended', "Blobby's jump game ended"));
		}
	}

	private _showJumpGameRetry(): void {
		const model = this._pendingJumpGameRetry;
		if (!model || !this._enabled || this._busy || this._isDead.get() || this._isDragging.get() || this._isAirborne() || !this._getJumpGamePlatform()) {
			return;
		}
		this._pendingJumpGameRetry = undefined;
		this._jumpGameRetry.value = this.instantiationService.createInstance(ChatPetJumpGameRetry, this._overlay, this._button.element, this.movementBounds, () => {
			if (!this._tryStartJumpGame(this._getJumpGamePlatform(), model)) {
				this._dismissJumpGameRetry();
			}
		}, () => {
			if (!this._tryStartJumpGame(this._getJumpGamePlatform())) {
				this._dismissJumpGameRetry();
			}
		}, () => this._dismissJumpGameRetry());
		this._button.setAriaLabel(this._getAriaLabel(false));
		const activeElement = dom.getActiveElement();
		if (activeElement === this._button.element || activeElement === dom.getWindow(this._button.element).document.body) {
			this._button.element.focus({ preventScroll: true });
		}
		status(localize('chatPet.jump.retryReady', "Blobby has landed. Retry or R resumes the same game. Reset or Z starts a new game. Tab to the recovery buttons."));
	}

	private _dismissJumpGameRetry(): void {
		this._pendingJumpGameRetry = undefined;
		if (this._jumpGameRetry.value) {
			this._jumpGameRetry.clear();
			this._button.setAriaLabel(this._getAriaLabel(this._transientState.get() === 'achievementUnlocked'));
		}
	}

	setHost(host: IChatPetWidgetHost): void {
		if (this._host.get() === host) {
			return;
		}

		this._stopJumpGame('immediate');
		this._endSurfaceJump();
		this._fallThroughPlatform = undefined;
		this._clearPlatformOccupation();
		this._restingPlatform = undefined;
		const transition = this._hostTransition.get();
		// Provisional hosts can be replaced before layout; depart from the last painted position.
		let source = transition
			? transition.phase === 'pending' ? transition.source : this._getHostPosition() ?? transition.source
			: this._lastHostPosition ?? this._getHostPosition();
		if (source && transition && (!host.transition || host.transition === this._host.get().transition)) {
			source = { ...source, transition: transition.source.transition };
		}
		const canAnimate = this._enabled && !this._motionReduced && !this._isDead.get() && !this._isDragging.get()
			&& (!this._isAirborne() || !!transition);
		this.parent.classList.remove('chat-pet-host');
		this.parent = host.parent;
		this.dragBounds = host.dragBounds;
		this.movementBounds = host.movementBounds;
		this.parent.classList.add('chat-pet-host');
		this.parent.prepend(this._overlay);
		this._observeHost(host);
		transaction(tx => {
			this._host.set(host, tx);
			this._finishHostTransition();
			this._lastHostPosition = source;
			this._hostTransition.set(canAnimate && source?.transition && host.transition && source.transition !== host.transition
				? { source, phase: 'pending' }
				: undefined, tx);
		});
		const pendingTransition = this._hostTransition.get();
		if (pendingTransition) {
			this._prepareHostTransition(pendingTransition.source);
		}
		this._handleHostLayoutChange();
		this._updateAnimationVisibility();
	}

	/** Tracks sprite visibility until its owning element is disposed. */
	private _observeAnimationVisibility(element: HTMLElement): IDisposable {
		this._animationVisibility.set(element, true);
		this._animationObserver?.observe(element);
		return toDisposable(() => {
			this._animationObserver?.unobserve(element);
			this._animationVisibility.delete(element);
		});
	}

	private _isAnimationVisible(element: HTMLElement): boolean {
		return element.isConnected && !dom.getWindow(element).document.hidden && this._animationVisibility.get(element) !== false;
	}

	private _updateAnimationVisibility(): void {
		const visible = this._isAnimationVisible(this._visual);
		this._button.element.classList.toggle('animation-paused', !visible);
		if (!visible) {
			this._gazeScheduler.cancel();
			this._cursorSamples.length = 0;
		} else if (this._enabled && doesChatPetStateTrackCursor(this._renderedState)) {
			this._gazeScheduler.schedule();
		}
		this._updateEyes(this._renderedState);
		this._onDidChangeAnimationVisibility.fire();
	}

	private _getHostPosition(): ChatPetHostPosition | undefined {
		const phase = this._hostTransition.get()?.phase;
		const element = phase === 'despawning' || phase === 'respawning' ? this._respawnEffect.container : this._button.element;
		const bounds = element.getBoundingClientRect();
		return this._enabled && bounds.width > 0 && bounds.height > 0
			? { left: bounds.left, top: bounds.top, transition: this._host.get().transition }
			: undefined;
	}

	private _rememberHostPosition(): void {
		if (!this._hostTransition.get() && !this._jumpGameActive.get()) {
			this._hostPositionScheduler.schedule();
		}
	}

	private _getHostTransitionTarget(): ChatPetHostPosition {
		const host = this._host.get();
		const inputBounds = this.dragBounds.getBoundingClientRect();
		const displaySize = this._getDisplaySize();
		const maximumLeft = inputBounds.right - displaySize;
		const left = this._hasCustomPosition && this._horizontalAnchor
			? getChatPetAnchoredHorizontalPosition(this._horizontalAnchor, inputBounds.left, maximumLeft)
			: getChatPetDefaultHorizontalPosition(inputBounds.left, maximumLeft);
		const top = this._getInitialPlatform(left + displaySize / 2).top - displaySize;
		return { left, top, transition: host.transition };
	}

	private _setHostTransitionPosition(element: HTMLElement, position: ChatPetHostPosition): void {
		const overlayBounds = this._overlay.getBoundingClientRect();
		element.style.left = `${position.left - overlayBounds.left}px`;
		element.style.top = `${position.top - overlayBounds.top}px`;
		element.style.right = 'auto';
		element.style.bottom = 'auto';
	}

	private _updateHostTransition(): void {
		const transition = this._hostTransition.get();
		if (!transition || this._getHorizontalBounds() === undefined) {
			return;
		}
		if (transition.phase === 'pending') {
			this._hostPositionScheduler.schedule();
		} else if (transition.phase === 'falling') {
			this._setHostTransitionPosition(this._button.element, this._getHostTransitionTarget());
		} else if (transition.phase === 'respawning') {
			this._updateRespawnEffectPosition();
		}
	}

	private _prepareHostTransition(source: ChatPetHostPosition): void {
		this._hopController.cancel();
		this._transientScheduler.cancel();
		this._blinkController.setEnabled(false);
		this._resetBounceCount();
		this._button.element.classList.remove('entering', 'exiting');
		this._button.element.tabIndex = -1;
		this._speechBubble.container.classList.add('hidden');
		// The previous input may already be detached, and the new input clips its contents.
		(this.parent.closest('.monaco-workbench') ?? dom.getWindow(this.parent).document.body).appendChild(this._overlay);
		this._overlay.classList.add('relocating');
		this._setHostTransitionPosition(this._button.element, source);
	}

	private _startHostTransition(): void {
		const transition = this._hostTransition.get();
		if (transition?.phase !== 'pending' || this._getHorizontalBounds() === undefined) {
			return;
		}
		const target = this._getHostTransitionTarget();
		if ((Math.abs(target.left - transition.source.left) <= POSITION_EPSILON && Math.abs(target.top - transition.source.top) <= POSITION_EPSILON)
			|| (target.transition === 'fall' && target.top <= transition.source.top + POSITION_EPSILON)) {
			this._finishHostTransition();
			return;
		}
		if (target.transition === 'fall') {
			this._hostTransition.set({ ...transition, phase: 'startingFall' }, undefined);
			this._renderState('falling', true);
		} else {
			this._hostTransition.set({ ...transition, phase: 'despawning' }, undefined);
			this._setHostTransitionPosition(this._respawnEffect.container, transition.source);
			this._button.element.classList.add('hidden');
			this._respawnEffect.container.classList.remove('hidden');
			this._startRespawnEffectAnimation();
		}
	}

	private _beginHostTransitionFall(): void {
		const transition = this._hostTransition.get();
		if (transition?.phase !== 'startingFall' && transition?.phase !== 'respawning') {
			return;
		}
		const target = this._getHostTransitionTarget();
		const sourceElement = transition.phase === 'respawning' ? this._respawnEffect.container : this._button.element;
		const source = sourceElement.getBoundingClientRect();
		const distance = target.top - source.top;
		this._setHostTransitionPosition(this._button.element, { ...target, left: source.left, top: source.top });
		this._respawnAnimation.clear();
		this._respawnEffect.container.classList.add('hidden');
		this._button.element.classList.remove('hidden');
		this._hostTransition.set({ ...transition, phase: 'falling' }, undefined);
		this._button.element.style.transitionDuration = `${getChatPetFallDuration(distance, this._hasAnimatedPropeller())}ms`;
		this._button.element.getBoundingClientRect();
		this._button.element.classList.add('falling');
		this._setHostTransitionPosition(this._button.element, target);
		if (distance <= POSITION_EPSILON) {
			this._finishHostTransition(true);
		}
	}

	private _completeHostTeleport(): void {
		const transition = this._hostTransition.get();
		if (transition?.phase === 'despawning') {
			this._hostTransition.set({ ...transition, phase: 'respawning' }, undefined);
			this._updateHostTransition();
			this._startRespawnEffectAnimation();
		} else if (transition?.phase === 'respawning') {
			this._renderState('falling', true);
		}
	}

	private _finishHostTransition(landed = false): void {
		if (!this._hostTransition.get()) {
			return;
		}
		this._hostPositionScheduler.cancel();
		this._spriteAnimation.clear();
		this._respawnAnimation.clear();
		this._respawnPosition = undefined;
		this._respawnEffect.container.classList.add('hidden');
		this._button.element.classList.remove('falling');
		this._button.element.style.transitionDuration = '';
		this._overlay.classList.remove('relocating');
		this.parent.prepend(this._overlay);
		this._button.element.classList.toggle('hidden', !this._enabled);
		this._button.element.tabIndex = this._enabled ? 0 : -1;
		if (this._getHorizontalBounds() !== undefined) {
			this._restingPlatform = undefined;
			this._updateRestingPosition();
		}
		transaction(tx => {
			this._idleExpired.set(false, tx);
			this._transientState.set(landed ? 'splat' : undefined, tx);
			this._hostTransition.set(undefined, tx);
		});
		if (landed) {
			this._transientScheduler.schedule(SPLAT_STATE_DURATION);
		}
		this._rememberHostPosition();
	}

	private _observeHost(host: IChatPetWidgetHost): void {
		const store = new DisposableStore();
		if (this._enabled) {
			store.add(this._resizeObserver.observe(host.dragBounds));
			store.add(this._resizeObserver.observe(host.movementBounds));
			store.add(this._resizeObserver.observe(host.parent));
		}
		store.add(host.onDidChangePlatform(() => this._updatePlatformPosition()));
		this._hostLayoutDisposables.value = store;
	}

	private _handleHostLayoutChange(): void {
		this._scheduleSubagentPetResize();
		if (this._jumpGame.value) {
			this._jumpGame.value.layout();
			return;
		}
		if (!this._enabled || this._getHorizontalBounds() === undefined) {
			return;
		}
		if (this._hostTransition.get()) {
			this._updateHostTransition();
			return;
		}
		if (!this._positionInitialized) {
			this._restoreHorizontalPosition();
			this._setInitialVerticalPosition();
			return;
		}
		this._updateSpeechBubblePosition();
		if (this._isDead.get()) {
			this._updateRespawnEffectPosition();
		} else if (this._isAirborne()) {
			if (this._button.element.classList.contains('throwing')) {
				this._throwGeometryDirty = true;
			}
		} else {
			this._updateRestingPosition();
		}
	}

	private _updatePlatformPosition(): void {
		this._scheduleSubagentPetResize();
		if (this._enabled && this._subagentPets.size) {
			this._settleSubagentPets(true);
		}
		if (this._jumpGame.value) {
			this._jumpGame.value.layout();
			return;
		}
		if (!this._enabled || this._isDead.get() || this._getHorizontalBounds() === undefined) {
			return;
		}
		if (this._hostTransition.get()) {
			this._updateHostTransition();
			return;
		}
		if (this._isAirborne()) {
			if (this._button.element.classList.contains('throwing')) {
				this._throwGeometryDirty = true;
			}
			return;
		}
		this._updateRestingPosition();
	}

	private _updateRestingPosition(): void {
		if (this._isDragging.get()) {
			return;
		}
		if (!this._positionInitialized) {
			this._restoreHorizontalPosition();
			if (!this._positionInitialized) {
				return;
			}
		}
		if (this._hasCustomPosition) {
			this._setAnchoredHorizontalPosition();
		} else {
			this._setDefaultHorizontalPosition();
		}
		this._reconcileRestingPlatform();
	}

	private _startDrag(event: PointerEvent): void {
		if (!this._enabled || this._jumpGameActive.get() || this._isDead.get() || this._isDragging.get() || this._isAirborne() || event.button !== 0) {
			return;
		}
		this._dismissJumpGameRetry();
		this._wake();
		dom.EventHelper.stop(event);
		this._button.element.focus();
		const targetWindow = dom.getWindow(this._button.element);
		const startX = event.clientX;
		const startY = event.clientY;
		const pointerSamples: ChatPetPointerSample[] = [{ x: startX, y: startY, time: targetWindow.performance.now() }];
		const buttonBounds = this._button.element.getBoundingClientRect();
		const overlayBounds = this._overlay.getBoundingClientRect();
		const startLeft = buttonBounds.left - overlayBounds.left;
		const startTop = buttonBounds.top - overlayBounds.top;
		let didDrag = false;

		this._dragMonitor.startMonitoring(this._button.element, event.pointerId, event.buttons, moveEvent => {
			const deltaX = moveEvent.clientX - startX;
			const deltaY = moveEvent.clientY - startY;
			const sampleTime = targetWindow.performance.now();
			pointerSamples.push({ x: moveEvent.clientX, y: moveEvent.clientY, time: sampleTime });
			while (pointerSamples.length > 2 && sampleTime - pointerSamples[0].time > THROW_VELOCITY_SAMPLE_DURATION) {
				pointerSamples.shift();
			}
			if (!didDrag && Math.hypot(deltaX, deltaY) < DRAG_THRESHOLD) {
				return;
			}

			if (!didDrag) {
				didDrag = true;
				this._button.element.classList.remove('entering');
				this._endSurfaceJump();
				this._button.element.classList.add('dragging');
				this._spriteAnimation.clear();
				this._setDragPosition(startLeft, startTop);
				this._dragOrigin = this._dragPosition;
				this._isDragging.set(true, undefined);
				this._clearPlatformOccupation();
			}
			dom.EventHelper.stop(moveEvent, true);
			this._trackCursor(moveEvent);
			this._setDragPosition(startLeft + deltaX, startTop + deltaY);
		}, browserEvent => {
			this._commitDragPosition();
			if (browserEvent instanceof targetWindow.PointerEvent) {
				this._trackCursor(browserEvent);
			}
			this._button.element.classList.remove('dragging', 'resisting', 'soft-resisting');
			if (didDrag) {
				this._suppressNextPointerClick = true;
				this._clickSuppressionScheduler.schedule();
				const throwVelocity = getChatPetThrowVelocity(pointerSamples, targetWindow.performance.now());
				if (!this._motionReduced && throwVelocity) {
					this._beginThrow(throwVelocity, false, CHAT_PET_MOUSE_BOUNCE_RELEASE_GRACE_DURATION);
				} else {
					this._beginFall(CHAT_PET_MOUSE_BOUNCE_RELEASE_GRACE_DURATION);
				}
			}
		});
	}

	private _commitDragPosition(): void {
		if (this._dragPosition) {
			this._button.element.style.left = `${this._dragPosition[0]}px`;
			this._button.element.style.top = `${this._dragPosition[1]}px`;
		}
		this._button.element.style.translate = '';
		this._dragOrigin = undefined;
		this._dragPosition = undefined;
	}

	private _setDragPosition(left: number, top: number): void {
		const geometry = this._getThrowGeometry();
		const [clampedLeft, clampedTop] = getChatPetDragPosition(left, top, geometry.bounds.minimumLeft, geometry.bounds.maximumLeft, geometry.bounds.minimumTop, geometry.floorTop);
		const landsOnPlatform = getChatPetFallTarget(
			geometry.overlayLeft + clampedLeft, geometry.overlayTop + clampedTop, geometry.displaySize, geometry.displaySize,
			this._getPlatforms(), geometry.overlayTop + geometry.floorTop + geometry.displaySize,
		).platform !== undefined;
		this._dragPosition = [clampedLeft, clampedTop];
		if (this._dragOrigin) {
			this._button.element.style.translate = `${clampedLeft - this._dragOrigin[0]}px ${clampedTop - this._dragOrigin[1]}px`;
		} else {
			this._button.element.style.left = `${clampedLeft}px`;
			this._button.element.style.top = `${clampedTop}px`;
		}
		this._button.element.style.right = 'auto';
		this._button.element.style.bottom = 'auto';
		this._hasCustomPosition = true;
		if (this._button.element.classList.contains('dragging')) {
			this._button.element.classList.toggle('soft-resisting', landsOnPlatform);
			this._button.element.classList.toggle('resisting', !landsOnPlatform);
		}
	}

	private _getFallTarget(): ChatPetLanding {
		const bounds = this._button.element.getBoundingClientRect();
		const movementBounds = this.movementBounds.getBoundingClientRect();
		return getChatPetFallTarget(
			bounds.left,
			bounds.top,
			this._getDisplaySize(),
			this._getDisplaySize(),
			this._getPlatforms(),
			movementBounds.bottom,
		);
	}

	private _getThrowGeometry(): ChatPetThrowGeometry {
		const overlayBounds = this._overlay.getBoundingClientRect();
		const movementBounds = this.movementBounds.getBoundingClientRect();
		const displaySize = this._getDisplaySize();
		return {
			bounds: {
				minimumLeft: movementBounds.left - overlayBounds.left,
				maximumLeft: Math.max(movementBounds.left - overlayBounds.left, movementBounds.right - overlayBounds.left - displaySize),
				minimumTop: movementBounds.top - overlayBounds.top,
			},
			displaySize,
			overlayLeft: overlayBounds.left,
			overlayTop: overlayBounds.top,
			floorTop: movementBounds.bottom - overlayBounds.top - displaySize,
		};
	}

	private _beginThrow(velocity: ChatPetThrowVelocity, preserveBounceCount = false, mouseBounceDelay = 0, startWithBounceImpact = false): void {
		this._clearPlatformOccupation();
		this._restingPlatform = undefined;
		const targetWindow = dom.getWindow(this._button.element);
		let geometry = this._getThrowGeometry();
		const maximumFallSpeed = getChatPetThrowMaximumFallSpeed(this._hasAnimatedPropeller());
		const buttonBounds = this._button.element.getBoundingClientRect();
		let motion: ChatPetThrowMotion = {
			left: getChatPetHorizontalPosition(buttonBounds.left - geometry.overlayLeft, geometry.bounds.minimumLeft, geometry.bounds.maximumLeft),
			top: buttonBounds.top - geometry.overlayTop,
			x: velocity.x,
			y: velocity.y,
		};
		this._endSurfaceJump();
		let rotation = 0;
		let wallImpact: { readonly wall: ChatPetWall; readonly endsAt: number } | undefined;
		let bounceImpactEndsAt: number | undefined;
		let startTime = targetWindow.performance.now();
		let lastFrameTime = startTime;

		if (!preserveBounceCount) {
			this._resetBounceCount();
		}
		this._cursorSamples.length = 0;
		this._mouseBounceAvailableAt = startTime + mouseBounceDelay;
		this._button.element.classList.remove('falling');
		this._button.element.style.transitionDuration = '';
		this._mouseBounceArmed = false;
		this._cursorContactingPet = this._cursorPosition !== undefined && isChatPetMouseContact(this._cursorPosition[0], this._cursorPosition[1], buttonBounds);
		if (velocity.x !== 0) {
			this._setFacingDirection(velocity.x < 0 ? 'left' : 'right');
		}
		this._transientScheduler.cancel();
		this._throwWallImpact = undefined;
		this._throwGeometryDirty = false;
		this._throwGeometryUnsettled = false;
		this._setThrowPosition(motion.left, motion.top);
		this._transientState.set('falling', undefined);
		this._isDragging.set(false, undefined);
		this._renderState('falling', true);
		this._button.element.classList.add('throwing');
		const beginBounceImpact = () => {
			const now = targetWindow.performance.now();
			startTime = now;
			lastFrameTime = now;
			bounceImpactEndsAt = now + CHAT_PET_WALL_IMPACT_DURATION;
			rotation = 0;
			this._button.element.style.transform = '';
			this._button.element.classList.add('bounce-impact');
			this._transientState.set('wallImpact', undefined);
		};
		this._throwBounceHandler = (pointerX, pointerVelocity, requireDescending, exactCollisionMotion) => {
			const now = targetWindow.performance.now();
			const collisionMotion = exactCollisionMotion ?? advanceChatPetThrow(motion, Math.min(THROW_MAX_FRAME_DURATION, Math.max(0, now - lastFrameTime)), geometry.bounds, maximumFallSpeed);
			if (!this._button.element.classList.contains('throwing') || wallImpact || bounceImpactEndsAt !== undefined || (requireDescending && !isChatPetMouseBounceEligible(collisionMotion.y))) {
				return false;
			}
			const bounds = this._button.element.getBoundingClientRect();
			motion = {
				...collisionMotion,
				...getChatPetMouseBounceVelocity(collisionMotion, pointerVelocity, pointerX, bounds.left, bounds.width),
			};
			this._throwWallImpact = undefined;
			beginBounceImpact();
			return true;
		};
		if (startWithBounceImpact) {
			beginBounceImpact();
		}

		const animationDisposables = new DisposableStore();
		const scheduledFrame = animationDisposables.add(new MutableDisposable<IDisposable>());
		const scheduleFrame = () => {
			scheduledFrame.value = dom.scheduleAtNextAnimationFrame(targetWindow, updateFrame);
		};
		const updateFrame = () => {
			if (this._throwAnimation.value !== animationDisposables) {
				return;
			}

			const now = targetWindow.performance.now();
			if (this._throwGeometryUnsettled) {
				// The pet stays where the host carried it, not where it was on screen.
				this._throwGeometryUnsettled = false;
				this._throwGeometryDirty = false;
				geometry = this._getThrowGeometry();
			} else if (this._throwGeometryDirty) {
				const previousGeometry = geometry;
				geometry = this._getThrowGeometry();
				this._throwGeometryDirty = false;
				motion = {
					...motion,
					left: getChatPetHorizontalPosition(motion.left + previousGeometry.overlayLeft - geometry.overlayLeft, geometry.bounds.minimumLeft, geometry.bounds.maximumLeft),
					top: motion.top + previousGeometry.overlayTop - geometry.overlayTop,
				};
				this._setThrowPosition(motion.left, motion.top);
			}
			if (shouldSettleChatPetThrow(startTime, now, motion.top, motion.y, geometry.floorTop)) {
				if (motion.top > geometry.floorTop) {
					this._finishThrow(true, { left: motion.left + geometry.overlayLeft, top: motion.top + geometry.overlayTop, platform: undefined });
					return;
				}
				motion = { ...motion, x: 0, y: Math.max(0, motion.y) };
				startTime = now;
			}
			if (bounceImpactEndsAt !== undefined) {
				if (now < bounceImpactEndsAt) {
					scheduleFrame();
					return;
				}
				bounceImpactEndsAt = undefined;
				lastFrameTime = now;
				this._button.element.classList.remove('bounce-impact');
				this._transientState.set('falling', undefined);
				scheduleFrame();
				return;
			}
			if (wallImpact) {
				if (now < wallImpact.endsAt) {
					scheduleFrame();
					return;
				}

				motion = {
					...motion,
					...getChatPetWallReboundVelocity(motion),
				};
				rotation = wallImpact.wall === 'left' ? -90 : 90;
				this._button.element.style.transform = `rotate(${rotation}deg)`;
				wallImpact = undefined;
				lastFrameTime = now;
				this._transientState.set('falling', undefined);
				scheduleFrame();
				return;
			}

			const elapsed = Math.min(THROW_MAX_FRAME_DURATION, Math.max(0, now - lastFrameTime));
			lastFrameTime = now;
			const previousMotion = motion;
			const step = advanceChatPetThrow(previousMotion, elapsed, geometry.bounds, maximumFallSpeed);
			const landing = getChatPetThrowLanding(
				previousMotion.left + geometry.overlayLeft,
				previousMotion.top + geometry.overlayTop,
				step.left + geometry.overlayLeft,
				step.top + geometry.overlayTop,
				geometry.displaySize,
				geometry.displaySize,
				this._getPlatforms(),
				geometry.floorTop + geometry.overlayTop,
			);
			const landingTime = landing && step.top !== previousMotion.top ? (landing.top - geometry.overlayTop - previousMotion.top) / (step.top - previousMotion.top) : undefined;
			const cursorPosition = this._cursorPosition;
			const mouseCollisionTime = isChatPetMouseBounceGracePeriodElapsed(now, this._mouseBounceAvailableAt) && this._mouseBounceArmed && !this._cursorContactingPet && cursorPosition
				? getChatPetMouseCollisionTime(
					geometry.overlayLeft + previousMotion.left,
					geometry.overlayTop + previousMotion.top,
					geometry.overlayLeft + step.left,
					geometry.overlayTop + step.top,
					geometry.displaySize,
					geometry.displaySize,
					cursorPosition[0],
					cursorPosition[1],
				)
				: undefined;
			if (cursorPosition && mouseCollisionTime !== undefined && (landingTime === undefined || mouseCollisionTime < landingTime)) {
				motion = advanceChatPetThrow(previousMotion, elapsed * mouseCollisionTime, geometry.bounds, maximumFallSpeed);
				rotation = getChatPetThrowRotation(rotation, motion.left - previousMotion.left, motion.y, elapsed * mouseCollisionTime);
				this._setThrowPosition(motion.left, motion.top);
				if (isChatPetMouseBounceEligible(motion.y) && this._bounceAirbornePet(cursorPosition[0], this._getCursorVelocity(now), true, motion)) {
					this._cursorContactingPet = true;
					scheduleFrame();
					return;
				}
			}
			motion = step;
			rotation = getChatPetThrowRotation(rotation, motion.left - previousMotion.left, motion.y, elapsed);
			this._setThrowPosition(motion.left, motion.top);
			if (motion.y >= 0 && landing) {
				this._finishThrow(true, landing);
				return;
			}

			if (step.wall) {
				this._throwWallImpact = step.wall;
				wallImpact = { wall: step.wall, endsAt: now + CHAT_PET_WALL_IMPACT_DURATION };
				this._setFacingDirection(step.wall);
				rotation = step.wall === 'left' ? -90 : 90;
				this._button.element.style.transform = `rotate(${rotation}deg)`;
				this._transientState.set('wallImpact', undefined);
				scheduleFrame();
				return;
			}

			this._button.element.style.transform = `rotate(${rotation}deg)`;
			scheduleFrame();
		};

		this._throwAnimation.value = animationDisposables;
		scheduleFrame();
	}

	private _setThrowPosition(left: number, top: number): void {
		this._button.element.style.left = `${left}px`;
		this._button.element.style.top = `${top}px`;
		this._button.element.style.right = 'auto';
		this._button.element.style.bottom = 'auto';
		this._hasCustomPosition = true;
		this._updateBounceCounterPosition();
	}

	private _finishThrow(announce = true, target?: ChatPetLanding): void {
		if (!this._button.element.classList.contains('throwing')) {
			return;
		}

		const wallImpact = this._throwWallImpact;
		this._throwBounceHandler = undefined;
		this._throwWallImpact = undefined;
		this._throwGeometryDirty = false;
		this._throwGeometryUnsettled = false;
		this._throwAnimation.clear();
		this._button.element.classList.remove('bounce-impact');
		this._button.element.style.transform = '';
		// Commit the reset before transitions resume, so completed spins do not unwind on landing.
		this._button.element.getBoundingClientRect();
		this._button.element.classList.remove('throwing');
		if (!target && !this._enabled) {
			return;
		}
		if (!target && !this._motionReduced) {
			this._beginFall();
			return;
		}
		this._completeFall(target ?? this._getFallTarget(), announce, wallImpact);
	}

	private _isAirborne(): boolean {
		return !!this._hostTransition.get() || this._button.element.classList.contains('falling') || this._button.element.classList.contains('throwing');
	}

	private _beginFall(mouseBounceDelay = 0): void {
		this._hopController.cancel();
		this._clearPlatformOccupation();
		this._restingPlatform = undefined;
		if (!this._motionReduced) {
			this._beginThrow({ x: 0, y: 0 }, false, mouseBounceDelay);
			return;
		}
		this._resetBounceCount();
		this._button.element.classList.remove('resisting', 'soft-resisting');
		this._isDragging.set(false, undefined);
		this._completeFall(this._getFallTarget(), true);
	}

	private _completeFall(landing: ChatPetLanding, announce: boolean, wallImpact?: ChatPetWall): void {
		this._jumpGameFallLayer.clear();
		this._fallThroughPlatform = undefined;
		const overlayBounds = this._overlay.getBoundingClientRect();
		this._setThrowPosition(landing.left - overlayBounds.left, landing.top - overlayBounds.top);
		if (landing.platform) {
			const respawned = this._respawnPhase === 'falling';
			this._respawnPhase = 'none';
			this._respawnPosition = undefined;
			const left = this._getCurrentLeft();
			this._setHorizontalPosition(left);
			this._setRestingPlatform(landing.platform);
			this._updateBounceCounterPosition();
			if (announce) {
				this._showTransientState('splat');
				if (respawned) {
					status(localize('chatPet.respawned', "The VS Code pet respawned"));
				} else if (shouldCelebrateChatPetBounceScore(this._bounceCount)) {
					status(localize('chatPet.bounceMilestone', "The VS Code pet landed with a {0}-bounce streak", this._bounceCount));
				} else if (wallImpact === 'left') {
					status(localize('chatPet.bouncedOffLeftWall', "The VS Code pet bounced off the left wall and landed on the chat input"));
				} else if (wallImpact === 'right') {
					status(localize('chatPet.bouncedOffRightWall', "The VS Code pet bounced off the right wall and landed on the chat input"));
				} else {
					status(localize('chatPet.landed', "The VS Code pet landed on the chat input"));
				}
			}
			this._showBounceResult();
			this._showBounceConfetti();
			return;
		}

		this._resetBounceCount();
		this._deathPosition = [
			Number.parseFloat(this._button.element.style.left),
			Number.parseFloat(this._button.element.style.top),
		];
		this._respawnPhase = 'none';
		this._respawnPosition = undefined;
		this._button.element.classList.add('hidden');
		this._button.element.tabIndex = -1;
		this._isDead.set(true, undefined);
		if (announce) {
			if (wallImpact === 'left') {
				status(localize('chatPet.bouncedOffLeftWallAndFell', "The VS Code pet bounced off the left wall, fell off, and will respawn automatically"));
			} else if (wallImpact === 'right') {
				status(localize('chatPet.bouncedOffRightWallAndFell', "The VS Code pet bounced off the right wall, fell off, and will respawn automatically"));
			} else {
				status(localize('chatPet.fellOff', "The VS Code pet fell off and will respawn automatically"));
			}
		}
	}

	private _showContextMenu(event?: MouseEvent): void {
		this._dismissJumpGameRetry();
		this._contextMenuVisible = true;
		const actions = new DisposableStore();
		this._contextMenuActions.value = actions;
		const achievements = actions.add(new Action(
			'chat.pet.achievements',
			localize('chatPet.achievements.action', "Achievements…"),
			undefined,
			true,
			() => this.commandService.executeCommand(CHAT_PET_OPEN_ACHIEVEMENTS_COMMAND_ID)
		));
		const changeColor = actions.add(new Action(
			CHAT_PET_CHANGE_COLOR_COMMAND_ID,
			localize('chatPet.changeColor.action', "Change Color"),
			undefined,
			true,
			() => this.commandService.executeCommand(CHAT_PET_CHANGE_COLOR_COMMAND_ID),
		));
		const grow = actions.add(new Action('chat.pet.grow', localize('chatPet.grow.action', "Grow"), undefined, true, () => {
			const scale = getChatPetScale(this._scale, CHAT_PET_SCALE_STEP);
			this.chatPetService.setScale(scale);
			status(localize('chatPet.grew', "VS Code pet size: {0} percent", Math.round(scale * 100)));
		}));
		const shrink = actions.add(new Action('chat.pet.shrink', localize('chatPet.shrink.action', "Shrink"), undefined, this._scale > CHAT_PET_MIN_SCALE, () => {
			const scale = getChatPetScale(this._scale, -CHAT_PET_SCALE_STEP);
			this.chatPetService.setScale(scale);
			status(localize('chatPet.shrank', "VS Code pet size: {0} percent", Math.round(scale * 100)));
		}));
		const resetSize = actions.add(new Action('chat.pet.resetSize', localize('chatPet.resetSize.action', "Reset Size"), undefined, this._scale !== CHAT_PET_DEFAULT_SCALE, () => {
			this.chatPetService.resetScale();
			status(localize('chatPet.sizeReset', "VS Code pet size: {0} percent", CHAT_PET_DEFAULT_SCALE * 100));
		}));
		const playJumpGame = this._getJumpGamePlatform() ? actions.add(new Action(
			'chat.pet.playJumpGame',
			localize('chatPet.playJumpGame.action', "Play Jump Game"),
			undefined,
			!this._busy && !this._isDead.get() && !this._isDragging.get() && !this._isAirborne(),
			() => {
				const platform = this._getJumpGamePlatform();
				if (platform) {
					this._tryStartJumpGame(platform);
				}
			},
		)) : undefined;
		const hide = actions.add(new Action(
			'chat.pet.hide',
			localize('chatPet.hide.action', "Hide Pet"),
			undefined,
			true,
			() => {
				if (this.chatPetService.enabled.get()) {
					this.chatPetService.toggle();
				}
			},
		));
		const interactionSeparator = new Separator();
		const appearanceSeparator = new Separator();
		const hideSeparator = new Separator();
		this.contextMenuService.showContextMenu({
			getAnchor: () => event ? new StandardMouseEvent(dom.getWindow(this._button.element), event) : this._button.element,
			autoSelectItem: !event,
			getActions: (): IAction[] => [
				achievements,
				...(playJumpGame ? [playJumpGame] : []),
				interactionSeparator,
				grow,
				shrink,
				resetSize,
				appearanceSeparator,
				changeColor,
				hideSeparator,
				hide,
			],
			onHide: () => {
				this._contextMenuVisible = false;
				if (this._contextMenuActions.value === actions) {
					this._contextMenuActions.clear();
				}
			},
		});
	}

	private _onKeyDown(event: KeyboardEvent): void {
		if (this._jumpGameActive.get()) {
			return;
		}
		if (!this._isDragging.get()) {
			this._dragMonitor.stopMonitoring(false);
		}
		const hasPointerInteraction = this._isDragging.get() || this._dragMonitor.isMonitoring();
		if (!isChatPetKeyboardInteractionEnabled(this._enabled, this._isDead.get(), hasPointerInteraction, this._isAirborne())) {
			return;
		}
		const keyboardEvent = new StandardKeyboardEvent(event);
		if (keyboardEvent.equals(KeyMod.Shift | KeyCode.F10) || keyboardEvent.equals(KeyCode.ContextMenu)) {
			keyboardEvent.preventDefault();
			keyboardEvent.stopPropagation();
			this._dismissBounceResult();
			this._showContextMenu();
			return;
		}
		let direction = 0;
		let throwRequested = false;
		if (keyboardEvent.equals(KeyMod.Shift | KeyCode.LeftArrow)) {
			direction = -1;
			throwRequested = true;
		} else if (keyboardEvent.equals(KeyMod.Shift | KeyCode.RightArrow)) {
			direction = 1;
			throwRequested = true;
		} else if (keyboardEvent.equals(KeyCode.LeftArrow)) {
			direction = -1;
		} else if (keyboardEvent.equals(KeyCode.RightArrow)) {
			direction = 1;
		} else {
			return;
		}

		this._wake();
		keyboardEvent.preventDefault();
		keyboardEvent.stopPropagation();
		this._dismissJumpGameRetry();
		const facingDirection = direction < 0 ? 'left' : 'right';
		if (this._transientState.get() === 'dizzy' || this._recordDirectionChange(facingDirection)) {
			return;
		}
		this._setFacingDirection(facingDirection);
		if (throwRequested && !this._motionReduced) {
			this._beginThrow({
				x: direction * THROW_KEYBOARD_HORIZONTAL_VELOCITY,
				y: -THROW_KEYBOARD_UPWARD_VELOCITY,
			});
			status(direction < 0
				? localize('chatPet.thrownLeft', "The VS Code pet was thrown toward the left wall")
				: localize('chatPet.thrownRight', "The VS Code pet was thrown toward the right wall"));
			return;
		}
		this._hopController.request(direction, this._motionReduced);
		status(direction < 0
			? localize('chatPet.movedLeft', "VS Code pet moved left")
			: localize('chatPet.movedRight', "VS Code pet moved right"));
	}

	private _getAriaLabel(achievementUnlocked: boolean, isGeneratingImage = false): string {
		if (this._jumpGameRetry.value) {
			return localize('chatPet.jump.retryPetLabel', "Blobby has landed. Press R to retry from before the fall in the same game or Z to reset to a new game. Tab to the recovery buttons. Press Escape to dismiss.");
		}
		if (achievementUnlocked) {
			return localize('chatPet.openAchievements', "Open pet achievements. A new achievement is unlocked.");
		}
		if (this._restingPlatform?.supportsJumpGame && !this._busy) {
			return localize('chatPet.playJumpGame', "Play Blobby's Jump Game. Activate the pet on this perch to play, or drag it to move it.");
		}
		const label = localize('chatPet.interact', "Interact with the VS Code pet. Drag it around the chat, or flick it toward either side to throw it. While it is falling, catch it with the pointer to bounce it; while it is airborne, press Enter or Space to bounce it. Use the left and right arrow keys to make it hop, or hold Shift to throw it toward a wall. Use the context menu to open achievements, change its size, or change its color.");
		if (this._enabled && !this._busy && this._getJumpGamePlatform()) {
			return localize('chatPet.playJumpGameFromInput', "{0} Choose Play Jump Game in the context menu to play from here.", label);
		}
		return isGeneratingImage ? localize('chatPet.painting', "Painting an image. {0}", label) : label;
	}

	private _getCurrentLeft(): number {
		return this._button.element.offsetLeft;
	}

	/** Returns the visible bounds and platforms for subagent pet placement. */
	private _getSubagentPetBounds(): { overlay: DOMRect; movement: DOMRect; platforms: readonly IChatPetPlatform[]; left: number; right: number; bottom: number; floor: number } {
		const overlay = this._overlay.getBoundingClientRect();
		const input = this.dragBounds.getBoundingClientRect();
		const movement = this.movementBounds.getBoundingClientRect();
		const platforms = this._getPlatforms();
		const platform = getChatPetFallTarget(input.left + input.width / 2, movement.top - 1, 0, 0, platforms, input.top).platform;
		const left = Math.max(0, input.left, movement.left, platform?.left ?? input.left);
		const right = Math.min(dom.getWindow(this._overlay).innerWidth, input.right, movement.right, platform?.right ?? input.right);
		const inset = Math.min(SUBAGENT_PET_EDGE_INSET, Math.max(0, (right - left) / 4));
		const floor = Math.min(input.top, movement.bottom);
		return { overlay, movement, platforms, left: left + inset - overlay.left, right: right - inset - overlay.left, bottom: Math.min(platform?.top ?? input.top, floor) - overlay.top, floor };
	}

	/** Choose a random landing point, accounting for subagent pets already on the platform. */
	private _getSubagentPetLanding(size: number): { left: number; top: number } | undefined {
		const bounds = this._getSubagentPetBounds();
		const { overlay, movement, platforms, floor } = bounds;
		const minimumLeft = bounds.left;
		const maximumLeft = bounds.right - size;
		const minimumTop = Math.max(movement.top - overlay.top, bounds.bottom - SUBAGENT_PET_MAX_STACKING_HEIGHT);
		if (maximumLeft < minimumLeft - 2 * SUBAGENT_PET_BOUNDARY_EPSILON || bounds.bottom - size < minimumTop - 2 * SUBAGENT_PET_BOUNDARY_EPSILON) {
			return undefined;
		}
		const mainPetLeft = this._button.element.offsetLeft;
		const beforeMainPet = Math.max(0, Math.min(maximumLeft, mainPetLeft - size) - minimumLeft);
		const afterMainPetStart = Math.max(minimumLeft, mainPetLeft + this._getDisplaySize());
		const afterMainPet = Math.max(0, maximumLeft - afterMainPetStart);
		const available = beforeMainPet + afterMainPet;
		const offset = this._random() * available;
		const candidates = [offset < beforeMainPet ? minimumLeft + offset : afterMainPetStart + offset - beforeMainPet,
			minimumLeft, maximumLeft, mainPetLeft - size, afterMainPetStart];
		// Platform and pet edges include exact-fitting gaps that random placement can miss.
		for (const platform of platforms) {
			candidates.push(platform.left - overlay.left, platform.right - overlay.left - size);
		}
		for (const pet of this._subagentPets.values()) {
			if (!pet.isRespawning()) {
				candidates.push(pet.left - size, pet.left + size);
			}
		}
		for (const left of candidates) {
			if (left < minimumLeft - SUBAGENT_PET_BOUNDARY_EPSILON || left > maximumLeft + SUBAGENT_PET_BOUNDARY_EPSILON || (left < mainPetLeft + this._getDisplaySize() && left + size > mainPetLeft)) {
				continue;
			}
			const landing = getChatPetFallTarget(overlay.left + left, -size, size, size, platforms, floor);
			let top = landing.top - overlay.top;
			for (const otherSubagentPet of this._subagentPets.values()) {
				if (otherSubagentPet.isRespawning()) {
					continue;
				}
				if (left < otherSubagentPet.left + size - SUBAGENT_PET_BOUNDARY_EPSILON && left + size > otherSubagentPet.left + SUBAGENT_PET_BOUNDARY_EPSILON) {
					top = Math.min(top, otherSubagentPet.top - size);
				}
			}
			if (top >= minimumTop - SUBAGENT_PET_BOUNDARY_EPSILON && top + size <= bounds.bottom + SUBAGENT_PET_BOUNDARY_EPSILON) {
				return { left, top };
			}
		}
		return undefined;
	}

	/** Releases a mini with no landing, retaining its active identity for a later retry. */
	private _hideSubagentPet(pet: SubagentPet): void {
		for (const [id, subagentPet] of this._subagentPets) {
			if (subagentPet === pet) {
				this._subagentPets.delete(id);
				this._subagentPetEffects.delete(pet);
				break;
			}
		}
	}

	/** Keeps existing pets for active subagents and fills available slots up to the limit. */
	private _updateSubagentPets(activeSubagentIds: ReadonlySet<string>, arrivalReady = false): void {
		if (activeSubagentIds !== this._activeSubagentIds) {
			this._activeSubagentIds = new Set(activeSubagentIds);
		}
		let removed = false;
		let added = false;
		for (const [id, subagentPet] of this._subagentPets) {
			if (!activeSubagentIds.has(id)) {
				removed = true;
				this._subagentPets.delete(id);
				this._despawningSubagentPetCount++;
				subagentPet.despawn(() => {
					this._subagentPetEffects.delete(subagentPet);
					this._despawningSubagentPetCount--;
					this._updateSubagentPets(this._activeSubagentIds);
				});
			}
		}
		if (removed && this._subagentPets.size) {
			this._settleSubagentPets();
		}
		for (const id of activeSubagentIds) {
			if (this._subagentPets.size + this._despawningSubagentPetCount >= SUBAGENT_PET_MAX_COUNT) {
				break;
			}
			if (this._subagentPets.has(id)) {
				continue;
			}
			if (this._subagentPetArrivalDelay > 0 && !arrivalReady) {
				if (!this._subagentPetArrivalScheduler.isScheduled()) {
					this._subagentPetArrivalScheduler.schedule(this._subagentPetArrivalDelay);
				}
				break;
			}
			const landing = this._getSubagentPetLanding(getSubagentPetSize(this._scale));
			if (!landing) {
				break;
			}
			added = true;
			const { left, top } = landing;
			const subagentPet = this._subagentPetEffects.add(new SubagentPet(this._getSubagentPetHost(), left, top));
			this._subagentPets.set(id, subagentPet);
			arrivalReady = false;
		}
		if (added || removed) {
			this._scheduleSubagentPetResize();
		}
	}

	/** Creates the shared subagent pet host on first use. */
	private _getSubagentPetHost(): SubagentPetHost {
		if (!this._subagentPetHost) {
			const widget = this;
			this._subagentPetHost = {
				layer: this._subagentPetLayer,
				overlay: this._overlay,
				eyes: this._eyes,
				onDidChangeAnimationVisibility: this._onDidChangeAnimationVisibility.event,
				get enabled() { return widget._enabled; },
				get motionReduced() { return widget._motionReduced; },
				get variant() { return widget._variant; },
				get color() { return widget._color; },
				get accessory() { return widget._selectedAccessory; },
				get scale() { return widget._scale; },
				random: this._random,
				isAnimationVisible: element => this._isAnimationVisible(this._visual) && this._isAnimationVisible(element),
				observeAnimationVisibility: element => this._observeAnimationVisibility(element),
				getDragBounds: () => this.dragBounds.getBoundingClientRect(),
				getMovementBounds: () => this.movementBounds.getBoundingClientRect(),
				getLanding: size => this._getSubagentPetLanding(size),
				hide: pet => this._hideSubagentPet(pet),
				scheduleResize: () => this._scheduleSubagentPetResize(),
				startAnimation: (source, sprite, animation, onComplete, reverse, onFrame, renderFrame) => this._startSpriteAnimation(source, sprite, animation, onComplete, reverse, onFrame, undefined, undefined, renderFrame),
			};
		}
		return this._subagentPetHost;
	}

	/** Settle each column from the bottom up so remaining subagent pets can support those above them. */
	private _settleSubagentPets(platformChanged = false): void {
		const overlay = this._overlay.getBoundingClientRect();
		const platforms = this._getPlatforms();
		const floor = platformChanged ? this.movementBounds.getBoundingClientRect().bottom : Math.min(this.dragBounds.getBoundingClientRect().top, this.movementBounds.getBoundingClientRect().bottom);
		const size = getSubagentPetSize(this._scale);
		const subagentPets = [...this._subagentPets.values()].filter(subagentPet => !subagentPet.isRespawning()).sort((a, b) => b.top - a.top);
		for (const [index, subagentPet] of subagentPets.entries()) {
			const landing = getChatPetFallTarget(overlay.left + subagentPet.left, overlay.top + subagentPet.top - POSITION_EPSILON, size, size, platforms, floor);
			let top = Math.max(subagentPet.top, landing.top - overlay.top);
			let supported = !!landing.platform;
			for (let below = 0; below < index; below++) {
				const support = subagentPets[below];
				if (!support.isRespawning() && subagentPet.left < support.left + size && subagentPet.left + size > support.left && support.top >= subagentPet.top + size - POSITION_EPSILON && support.top - size <= top) {
					top = Math.min(top, support.top - size);
					supported = true;
				}
			}
			if (top > subagentPet.top + POSITION_EPSILON) {
				subagentPet.fallTo(top, platformChanged && !supported);
			}
		}
	}

	/** Schedules one bounds check for the current group of subagent pets. */
	private _scheduleSubagentPetResize(): void {
		if ((this._subagentPets.size || this._activeSubagentIds.size) && !this._subagentPetResizeScheduler.isScheduled()) {
			this._subagentPetResizeScheduler.schedule();
		}
	}

	/** Relocates pets outside the bounds, also checking overlaps and support after scaling. */
	private _reconcileSubagentPetResize(checkPlacement = false): void {
		const subagentPets = [...this._subagentPets.values()].filter(subagentPet => !subagentPet.isRespawning());
		if (checkPlacement) {
			subagentPets.sort((a, b) => b.top - a.top);
		}
		const { overlay, movement, platforms, floor, left, right, bottom } = this._getSubagentPetBounds();
		const size = getSubagentPetSize(this._scale);
		let displaced = false;
		for (const subagentPet of subagentPets) {
			const subagentPetLeft = subagentPet.left;
			const subagentPetTop = subagentPet.top;
			const outsideBounds = subagentPetLeft < left - SUBAGENT_PET_BOUNDARY_EPSILON
				|| subagentPetLeft + size > right + SUBAGENT_PET_BOUNDARY_EPSILON
				|| subagentPetTop < Math.max(movement.top - overlay.top, bottom - SUBAGENT_PET_MAX_STACKING_HEIGHT) - SUBAGENT_PET_BOUNDARY_EPSILON
				|| subagentPetTop + size > bottom + SUBAGENT_PET_BOUNDARY_EPSILON;
			let invalidPlacement = false;
			if (checkPlacement && !outsideBounds) {
				const overlaps = subagentPets.some(other => other !== subagentPet && !other.isRespawning()
					&& subagentPetLeft < other.left + size - SUBAGENT_PET_BOUNDARY_EPSILON && subagentPetLeft + size > other.left + SUBAGENT_PET_BOUNDARY_EPSILON
					&& subagentPetTop < other.top + size - SUBAGENT_PET_BOUNDARY_EPSILON && subagentPetTop + size > other.top + SUBAGENT_PET_BOUNDARY_EPSILON);
				const landing = getChatPetFallTarget(overlay.left + subagentPetLeft, overlay.top + subagentPetTop - POSITION_EPSILON, size, size, platforms, floor);
				const supported = Math.abs(landing.top - overlay.top - subagentPetTop) <= SUBAGENT_PET_BOUNDARY_EPSILON
					|| subagentPets.some(other => other !== subagentPet && !other.isRespawning()
						&& subagentPetLeft < other.left + size && subagentPetLeft + size > other.left
						&& Math.abs(subagentPetTop + size - other.top) <= SUBAGENT_PET_BOUNDARY_EPSILON);
				invalidPlacement = overlaps || !supported;
			}
			if (outsideBounds || invalidPlacement) {
				displaced = true;
				subagentPet.fallTo(movement.bottom - overlay.top - size, true);
			}
		}
		if (displaced) {
			this._settleSubagentPets();
		}
		this._updateSubagentPets(this._activeSubagentIds);
	}

	private _getDisplaySize(): number {
		return CHAT_PET_SOURCE_SIZE / 2 * this._scale;
	}

	private _setScale(scale: number): void {
		this._stopJumpGame('restore');
		const previousSize = getSubagentPetSize(this._scale);
		this._scale = scale;
		const subagentPetScale = scale * SUBAGENT_PET_SCALE;
		const size = getSubagentPetSize(scale);
		const subagentPets = [...this._subagentPets.values()].map(subagentPet => ({ subagentPet, left: subagentPet.left, top: subagentPet.top })).sort((a, b) => b.top - a.top);
		for (const [index, entry] of subagentPets.entries()) {
			let supportTop: number | undefined;
			if (!entry.subagentPet.isRespawning()) {
				for (let below = 0; below < index; below++) {
					const support = subagentPets[below];
					if (!support.subagentPet.isRespawning() && entry.left < support.left + previousSize && entry.left + previousSize > support.left && Math.abs(entry.top + previousSize - support.top) <= SUBAGENT_PET_BOUNDARY_EPSILON) {
						supportTop = Math.min(supportTop ?? Infinity, support.subagentPet.top - size);
					}
				}
			}
			entry.subagentPet.setScale(subagentPetScale, supportTop ?? entry.top + previousSize - size);
		}
		this._reconcileSubagentPetResize(true);
		this._scheduleSubagentPetResize();
		const displaySize = this._getDisplaySize();
		this._button.element.style.width = `${displaySize}px`;
		this._button.element.style.height = `${displaySize}px`;
		this._visual.style.transform = `scale(${scale})`;
		this._updateBounceCounterPosition();
		if (this._hostTransition.get()) {
			this._updateHostTransition();
			return;
		}
		if (this._button.element.classList.contains('throwing')) {
			this._throwGeometryDirty = true;
		}
		if (!this._enabled || this._isDead.get() || this._isDragging.get() || this._isAirborne()) {
			return;
		}
		this._updateRestingPosition();
	}

	private _setHorizontalPosition(left: number): boolean {
		const bounds = this._getHorizontalBounds();
		if (!bounds) {
			return false;
		}
		const clamped = this._applyHorizontalPosition(left, bounds, true);
		if (this._activeSubagentIds.size > this._subagentPets.size + this._despawningSubagentPetCount && !this._subagentPetArrivalScheduler.isScheduled()) {
			this._subagentPetArrivalScheduler.schedule(this._subagentPetArrivalDelay);
		}
		return clamped;
	}

	private _setAnchoredHorizontalPosition(): void {
		const bounds = this._getHorizontalBounds();
		if (!bounds) {
			return;
		}
		const left = this._horizontalAnchor
			? getChatPetAnchoredHorizontalPosition(this._horizontalAnchor, bounds.minimumLeft, bounds.maximumLeft)
			: this._getCurrentLeft();
		this._applyHorizontalPosition(left, bounds, false);
	}

	private _applyHorizontalPosition(left: number, bounds: { readonly minimumLeft: number; readonly maximumLeft: number }, updateAnchor: boolean): boolean {
		const { minimumLeft, maximumLeft } = bounds;
		const clampedLeft = getChatPetHorizontalPosition(left, minimumLeft, maximumLeft);
		this._button.element.style.left = `${clampedLeft}px`;
		this._button.element.style.right = 'auto';
		this._positionInitialized = true;
		this._hasCustomPosition = true;
		if (updateAnchor) {
			this._horizontalAnchor = getChatPetHorizontalAnchor(clampedLeft, minimumLeft, maximumLeft);
			this.chatPetService.setHorizontalPosition(this._horizontalAnchor);
		}
		this._updateSpeechBubblePosition();
		return clampedLeft !== left;
	}

	private _setDefaultHorizontalPosition(): void {
		const bounds = this._getHorizontalBounds();
		if (!bounds) {
			return;
		}
		const { minimumLeft, maximumLeft } = bounds;
		this._button.element.style.left = `${getChatPetDefaultHorizontalPosition(minimumLeft, maximumLeft)}px`;
		this._button.element.style.right = 'auto';
		this._positionInitialized = true;
		this._hasCustomPosition = false;
		this._horizontalAnchor = undefined;
		this._updateSpeechBubblePosition();
	}

	private _getHorizontalBounds(): { readonly minimumLeft: number; readonly maximumLeft: number } | undefined {
		const overlayBounds = this._overlay.getBoundingClientRect();
		const inputBounds = this.dragBounds.getBoundingClientRect();
		if (overlayBounds.width <= 0 || inputBounds.width <= 0) {
			return undefined;
		}
		return {
			minimumLeft: inputBounds.left - overlayBounds.left,
			maximumLeft: inputBounds.right - overlayBounds.left - this._getDisplaySize(),
		};
	}

	private _getPlatforms(): readonly IChatPetPlatform[] {
		const host = this._host.get();
		if (host.getPlatforms) {
			const platforms = host.getPlatforms();
			return this._fallThroughPlatform ? platforms.filter(platform => platform.element !== this._fallThroughPlatform) : platforms;
		}
		const hostBounds = this._overlay.getBoundingClientRect();
		const inputBounds = this.dragBounds.getBoundingClientRect();
		return [{
			left: inputBounds.left,
			right: inputBounds.right,
			top: getChatPetPlatformTop(hostBounds.top, inputBounds.top, host.getPlatformTop(undefined)),
			isDefault: true,
		}];
	}

	private _getInitialPlatform(petCenterX = this._overlay.getBoundingClientRect().left + this._getCurrentLeft() + this._getDisplaySize() / 2): IChatPetPlatform {
		const inputBounds = this.dragBounds.getBoundingClientRect();
		const fallback = {
			left: inputBounds.left,
			right: inputBounds.right,
			top: inputBounds.top,
			element: this.dragBounds,
			isDefault: true,
		};
		return this._getPlatforms()
			.filter(platform => platform.isDefault && petCenterX >= platform.left && petCenterX <= platform.right)
			.reduce<IChatPetPlatform>((topmost, platform) => platform.top <= topmost.top ? platform : topmost, fallback);
	}

	private _setInitialVerticalPosition(): void {
		if (this._getHorizontalBounds() === undefined) {
			return;
		}
		this._setRestingPlatform(this._getInitialPlatform());
	}

	private _reconcileRestingPlatform(): void {
		const current = this._restingPlatform;
		if (!current) {
			this._setInitialVerticalPosition();
			return;
		}

		const overlayBounds = this._overlay.getBoundingClientRect();
		const petCenterX = overlayBounds.left + this._getCurrentLeft() + this._getDisplaySize() / 2;
		const platforms = this._getPlatforms();
		const supportingPlatform = platforms.find(platform => petCenterX >= platform.left && petCenterX <= platform.right
			&& (current.element ? platform.element === current.element : Math.abs(platform.top - current.top) <= POSITION_EPSILON));
		const bottom = overlayBounds.top + Number.parseFloat(this._button.element.style.top) + this._getDisplaySize();
		if (supportingPlatform && supportingPlatform.top <= bottom + POSITION_EPSILON) {
			this._setRestingPlatform(supportingPlatform);
			return;
		}

		// A surface that appeared over the pet's own leaves nothing to fall onto, so the pet climbs it.
		const groundTop = Math.max(bottom, this._getCoveredSurfaceTop(current, platforms, petCenterX) ?? bottom);
		const raisedPlatform = getChatPetRaisedPlatform(platforms, petCenterX, groundTop);
		if (raisedPlatform) {
			this._jumpOntoPlatform(raisedPlatform, groundTop);
			return;
		}

		this._beginFall();
		// The layout change that prompted this may not have finished moving the host yet.
		this._throwGeometryUnsettled = this._button.element.classList.contains('throwing');
	}

	/** Top of a surface the pet stood on that still shows under it, beneath the surfaces that replaced it. */
	private _getCoveredSurfaceTop(surface: IChatPetPlatform, platforms: readonly IChatPetPlatform[], petCenterX: number): number | undefined {
		const element = surface.element;
		if (!element?.isConnected || platforms.some(platform => platform.element === element) || !element.checkVisibility({ checkVisibilityCSS: true })) {
			return undefined;
		}
		const bounds = element.getBoundingClientRect();
		return bounds.height > 0 && petCenterX >= bounds.left && petCenterX <= bounds.right ? bounds.top : undefined;
	}

	/**
	 * Rests on a surface at or above the pet, jumping up from `groundTop` unless motion is reduced.
	 * The pet rests there at once and only the drawn position travels, so the jump holds no state
	 * that a layout change could strand.
	 */
	private _jumpOntoPlatform(platform: IChatPetPlatform, groundTop: number): void {
		const button = this._button.element;
		const distance = groundTop - platform.top;
		const jumping = button.classList.contains('surface-jump');
		this._setRestingPlatform(platform);
		if (this._motionReduced || !this._isAnimationVisible(this._visual) || (!jumping && distance <= POSITION_EPSILON)) {
			this._endSurfaceJump();
			return;
		}
		if (!jumping) {
			this._beginSurfaceJump(distance);
			return;
		}
		// A surface that rises while the pet still crouches on the old ground extends the leap. Once the
		// pet has left that ground, it lands where it was heading and jumps again from there, so that
		// its drawn position never moves with its resting place.
		const [, drawnOffset = '0'] = dom.getWindow(button).getComputedStyle(button).translate.split(' ');
		const groundOffset = this._getSurfaceJumpOffset(SURFACE_JUMP_LANDING_PROPERTY) + this._getSurfaceJumpOffset(SURFACE_JUMP_DISTANCE_PROPERTY);
		const property = Math.abs(Number.parseFloat(drawnOffset) - groundOffset) <= POSITION_EPSILON ? SURFACE_JUMP_DISTANCE_PROPERTY : SURFACE_JUMP_LANDING_PROPERTY;
		button.style.setProperty(property, `${this._getSurfaceJumpOffset(property) + distance}px`);
	}

	/** Plays the jump sprite and the travel together, from `distance` below where the pet rests. */
	private _beginSurfaceJump(distance: number): void {
		const button = this._button.element;
		button.style.setProperty(SURFACE_JUMP_DISTANCE_PROPERTY, `${distance}px`);
		this._hopController.cancel();
		// The jump sprite faces the way the pet does, not the way it last hopped.
		delete button.dataset.hopDirection;
		button.classList.remove('entering');
		button.classList.add('surface-jump');
		this._showTransientState('jump', false);
	}

	/** Ends a jump that has landed, jumping again when a surface rose after the pet left the ground. */
	private _finishSurfaceJump(): void {
		const remainingDistance = this._getSurfaceJumpOffset(SURFACE_JUMP_LANDING_PROPERTY);
		this._endSurfaceJump();
		if (remainingDistance > POSITION_EPSILON && this._isAnimationVisible(this._visual)) {
			// The finished travel has to be flushed for the same class to start the next one.
			void this._button.element.offsetWidth;
			this._beginSurfaceJump(remainingDistance);
		}
	}

	private _endSurfaceJump(): void {
		this._button.element.classList.remove('surface-jump');
		this._button.element.style.removeProperty(SURFACE_JUMP_DISTANCE_PROPERTY);
		this._button.element.style.removeProperty(SURFACE_JUMP_LANDING_PROPERTY);
	}

	private _getSurfaceJumpOffset(property: string): number {
		return Number.parseFloat(this._button.element.style.getPropertyValue(property)) || 0;
	}

	private _setRestingPlatform(platform: IChatPetPlatform): void {
		const overlayBounds = this._overlay.getBoundingClientRect();
		this._button.element.style.top = `${platform.top - overlayBounds.top - this._getDisplaySize()}px`;
		this._button.element.style.bottom = 'auto';
		const jumpGameAvailabilityChanged = this._restingPlatform?.supportsJumpGame !== platform.supportsJumpGame;
		this._restingPlatform = platform;
		if (jumpGameAvailabilityChanged) {
			this._button.setAriaLabel(this._getAriaLabel(this._transientState.get() === 'achievementUnlocked'));
		}
		this._updatePlatformOccupation(platform.top);
		this._jumpGameRetry.value?.layout();
		this._rememberHostPosition();
	}

	private _updatePlatformOccupation(platformTop = this._restingPlatform?.top): void {
		const host = this._host.get();
		if (!host.setPlatformOccupation) {
			return;
		}
		if (platformTop === undefined || !this._enabled || this._jumpGameActive.get() || this._isDead.get() || this._isDragging.get() || this._isAirborne()) {
			host.setPlatformOccupation(undefined);
			return;
		}
		const overlayBounds = this._overlay.getBoundingClientRect();
		host.setPlatformOccupation({
			centerX: overlayBounds.left + this._getCurrentLeft() + this._getDisplaySize() / 2,
			top: platformTop,
			width: this._getDisplaySize(),
		});
	}

	private _clearPlatformOccupation(): void {
		this._host.get().setPlatformOccupation?.(undefined);
	}

	private _showRespawnSequence(): void {
		this._blinkController.setEnabled(false);
		this._button.element.classList.add('hidden');
		this._button.element.tabIndex = -1;
		const startsDespawning = this._respawnPhase === 'none';
		if (startsDespawning) {
			this._respawnPhase = 'despawning';
		}
		if (this._respawnPhase !== 'despawning' && this._respawnPhase !== 'respawning') {
			return;
		}
		this._respawnEffect.container.classList.remove('hidden');
		this._updateRespawnEffectPosition();
		this._startRespawnEffectAnimation();
		if (startsDespawning) {
			this._respawnEffectScheduler.schedule(this._motionReduced ? RESPAWN_EFFECT_REDUCED_MOTION_DURATION : RESPAWN_EFFECT_DURATION);
		}
	}

	private _updateRespawnEffectPosition(): void {
		const transition = this._hostTransition.get();
		const phase = transition?.phase ?? this._respawnPhase;
		const overlayBounds = this._overlay.getBoundingClientRect();
		const movementBounds = this.movementBounds.getBoundingClientRect();
		const displaySize = this._getDisplaySize();
		let left: number;
		let top: number;
		if (phase === 'despawning') {
			if (!this._deathPosition) {
				return;
			}
			const minimumLeft = movementBounds.left - overlayBounds.left;
			const maximumLeft = movementBounds.right - overlayBounds.left - displaySize;
			const minimumTop = movementBounds.top - overlayBounds.top;
			const maximumTop = movementBounds.bottom - overlayBounds.top - displaySize;
			[left, top] = getChatPetDragPosition(this._deathPosition[0], this._deathPosition[1], minimumLeft, maximumLeft, minimumTop, maximumTop);
			this._deathPosition = [left, top];
		} else if (phase === 'respawning') {
			const inputBounds = this.dragBounds.getBoundingClientRect();
			const minimumLeft = inputBounds.left - overlayBounds.left;
			const maximumLeft = inputBounds.right - overlayBounds.left - displaySize;
			left = transition ? this._getHostTransitionTarget().left - overlayBounds.left : getChatPetDefaultHorizontalPosition(minimumLeft, maximumLeft);
			top = movementBounds.top - overlayBounds.top;
			this._respawnPosition = [left, top];
		} else {
			return;
		}
		this._respawnEffect.container.style.left = `${left}px`;
		this._respawnEffect.container.style.top = `${top}px`;
	}

	private _showRespawnEffect(): void {
		if (!this._enabled || !this._isDead.get() || this._respawnPhase !== 'despawning') {
			return;
		}
		this._respawnPhase = 'respawning';
		this._respawnAnimation.clear();
		this._updateRespawnEffectPosition();
		this._startRespawnEffectAnimation();
		this._respawnFallScheduler.schedule(this._motionReduced ? RESPAWN_EFFECT_REDUCED_MOTION_DURATION : RESPAWN_EFFECT_DURATION);
		status(localize('chatPet.respawning', "The VS Code pet is respawning"));
	}

	private _startRespawnEffectAnimation(): void {
		const transition = this._hostTransition.get();
		const phase = transition?.phase ?? this._respawnPhase;
		if (phase !== 'despawning' && phase !== 'respawning') {
			return;
		}
		const sources = getRespawnSpriteSources(this._variant);
		const source = this._motionReduced ? sources.reducedMotion : sources.animated;
		if (!isChatPetImageSource(this._respawnEffect.image, source.url)) {
			this._respawnAnimation.clear();
			setChatPetImageSource(this._respawnEffect.image, source.url);
			return;
		}
		if (this._respawnEffect.image.complete && this._respawnEffect.image.naturalWidth > 0) {
			this._respawnAnimation.clear();
			this._startSpriteAnimation(source, this._respawnEffect, this._respawnAnimation, transition ? () => this._completeHostTeleport() : undefined, phase === 'despawning');
		}
	}

	private _beginRespawnFall(): void {
		if (!this._enabled || !this._isDead.get() || this._respawnPhase !== 'respawning') {
			return;
		}
		this._respawnPhase = 'falling';
		this._resetBounceCount();
		this._respawnAnimation.clear();
		this._respawnEffect.container.classList.add('hidden');
		this._deathPosition = undefined;
		this._transientState.set('falling', undefined);
		this._button.element.classList.remove('falling', 'throwing', 'dragging', 'resisting', 'soft-resisting');
		this._button.element.style.transform = '';
		this._button.element.classList.remove('hidden');
		this._button.element.tabIndex = 0;
		if (!this._respawnPosition) {
			this._updateRespawnEffectPosition();
		}
		const [spawnLeft, spawnTop] = this._respawnPosition ?? [this._getCurrentLeft(), 0];
		this._button.element.style.left = `${spawnLeft}px`;
		this._button.element.style.right = 'auto';
		this._hasCustomPosition = false;
		this._button.element.style.top = `${spawnTop}px`;
		this._button.element.style.bottom = 'auto';
		this._isDead.set(false, undefined);
		this._beginFall();
	}

	private _updateSpeechBubblePosition(): void {
		this._jumpGameRetry.value?.layout();
		const buttonBounds = this._button.element.getBoundingClientRect();
		const inputBounds = this.dragBounds.getBoundingClientRect();
		const speechBubbleLeft = shouldPlaceChatPetSpeechBubbleLeft(this._renderedState, buttonBounds.right, inputBounds.right, this._scale);
		this._button.element.classList.toggle('speech-bubble-left', speechBubbleLeft);
		if (speechBubbleLeft !== this._speechBubbleLeft) {
			this._speechBubbleLeft = speechBubbleLeft;
			this._speechBubble.redrawFrame?.();
		}
		const wideSpriteOffset = getChatPetWideSpriteHorizontalOffset(this._renderedState, this._facingController.direction, buttonBounds.left, buttonBounds.right, inputBounds.left, inputBounds.right, this._scale);
		setChatPetWideLayerOffset(wideSpriteOffset, [
			...(this._activeSprite ? [this._activeSprite.container] : []),
			this._eyes,
			this._propellerPoseContainer,
			this._eyeAccessoryContainer,
		]);
	}

	private _tryMouseBounce(now: number, previousCursorPosition?: readonly [number, number]): boolean {
		if (!this._enabled || this._motionReduced || this._isDead.get() || this._hostTransition.get() || !this._isAirborne() || !this._cursorPosition) {
			this._cursorContactingPet = false;
			return false;
		}
		if (!isChatPetMouseBounceGracePeriodElapsed(now, this._mouseBounceAvailableAt)) {
			const bounds = this._button.element.getBoundingClientRect();
			this._cursorContactingPet = isChatPetMouseContact(this._cursorPosition[0], this._cursorPosition[1], bounds);
			this._mouseBounceArmed = false;
			return false;
		}
		const bounds = this._button.element.getBoundingClientRect();
		let pointerX = this._cursorPosition[0];
		const currentlyContacting = isChatPetMouseContact(pointerX, this._cursorPosition[1], bounds);
		if (this._cursorContactingPet) {
			this._cursorContactingPet = currentlyContacting;
			this._mouseBounceArmed = !currentlyContacting;
			return false;
		}
		let contacting = currentlyContacting;
		if (!contacting && previousCursorPosition) {
			const collisionTime = getChatPetMouseCollisionTime(
				bounds.left - previousCursorPosition[0],
				bounds.top - previousCursorPosition[1],
				bounds.left - this._cursorPosition[0],
				bounds.top - this._cursorPosition[1],
				bounds.width,
				bounds.height,
				0,
				0,
			);
			if (collisionTime !== undefined) {
				pointerX = previousCursorPosition[0] + (this._cursorPosition[0] - previousCursorPosition[0]) * collisionTime;
				contacting = true;
			}
		}
		if (!contacting) {
			this._cursorContactingPet = false;
			return false;
		}
		const bounced = this._bounceAirbornePet(pointerX, this._getCursorVelocity(now), true);
		this._cursorContactingPet = bounced;
		return bounced;
	}

	private _trackCursor(event: PointerEvent): void {
		const now = dom.getWindow(this._button.element).performance.now();
		const previousCursorPosition = this._cursorPosition;
		this._cursorPosition = [event.clientX, event.clientY];
		this._mouseBounceArmed = isChatPetMouseBounceGracePeriodElapsed(now, this._mouseBounceAvailableAt);
		this._cursorSamples.push({ x: event.clientX, y: event.clientY, time: now });
		while (this._cursorSamples.length > 2 && (this._cursorSamples.length > POINTER_VELOCITY_SAMPLE_LIMIT || now - this._cursorSamples[0].time > THROW_VELOCITY_SAMPLE_DURATION)) {
			this._cursorSamples.shift();
		}
		this._tryMouseBounce(now, previousCursorPosition);
	}

	private _getCursorVelocity(now: number): ChatPetThrowVelocity {
		return getChatPetThrowVelocity(this._cursorSamples, now) ?? { x: 0, y: 0 };
	}

	private _bounceAirbornePet(pointerX: number, pointerVelocity: ChatPetThrowVelocity, requireDescending = false, collisionMotion?: ChatPetThrowMotion): boolean {
		if (!this._enabled || this._motionReduced || this._isDead.get() || this._hostTransition.get()) {
			return false;
		}
		let bounced = false;
		if (this._button.element.classList.contains('throwing')) {
			bounced = this._throwBounceHandler?.(pointerX, pointerVelocity, requireDescending, collisionMotion) ?? false;
		} else if (this._button.element.classList.contains('falling')) {
			const bounds = this._button.element.getBoundingClientRect();
			const velocity = getChatPetMouseBounceVelocity({ x: 0, y: 0 }, pointerVelocity, pointerX, bounds.left, bounds.width);
			this._beginThrow(velocity, true, 0, true);
			bounced = true;
		}
		if (bounced) {
			this._bounceResultScheduler.cancel();
			this._mouseBounceArmed = false;
			this._bounceResultVisible = false;
			this._bounceCount++;
			this._bounceCounter.textContent = String(this._bounceCount);
			this._bounceCounter.classList.remove('hidden');
			this._updateBounceCounterPosition();
			status(localize('chatPet.bounceCount', "VS Code pet bounce count: {0}", this._bounceCount));
		}
		return bounced;
	}

	private _updateBounceCounterPosition(): void {
		if (this._bounceCount === 0) {
			return;
		}
		const left = Number.parseFloat(this._button.element.style.left);
		const top = Number.parseFloat(this._button.element.style.top);
		if (!Number.isFinite(left) || !Number.isFinite(top)) {
			return;
		}
		this._bounceCounter.style.left = `${left + this._getDisplaySize()}px`;
		this._bounceCounter.style.top = `${top}px`;
	}

	private _showBounceConfetti(): void {
		if (this._motionReduced || !shouldCelebrateChatPetBounceScore(this._bounceCount)) {
			return;
		}
		const overlayBounds = this._overlay.getBoundingClientRect();
		const petBounds = this._button.element.getBoundingClientRect();
		this._confettiAnchor.style.left = `${petBounds.left - overlayBounds.left}px`;
		this._confettiAnchor.style.top = `${petBounds.top - overlayBounds.top}px`;
		this._confettiAnchor.style.width = `${petBounds.width}px`;
		this._confettiAnchor.style.height = `${petBounds.height}px`;
		triggerConfettiAnimation(this._confettiAnchor);
	}

	private _resetBounceCount(): void {
		this._bounceResultScheduler.cancel();
		this._bounceCount = 0;
		this._bounceResultVisible = false;
		this._cursorContactingPet = false;
		this._mouseBounceArmed = false;
		this._mouseBounceAvailableAt = 0;
		this._bounceCounter.textContent = '';
		this._bounceCounter.classList.add('hidden');
	}

	private _showBounceResult(): void {
		this._cursorContactingPet = false;
		this._mouseBounceArmed = false;
		this._mouseBounceAvailableAt = 0;
		this._bounceResultVisible = this._bounceCount > 0;
		if (this._bounceResultVisible) {
			this._updateBounceCounterPosition();
			this._bounceResultScheduler.schedule();
		}
	}

	private _dismissBounceResult(): void {
		if (this._bounceResultVisible) {
			this._resetBounceCount();
		}
	}

	private _updateGaze(): void {
		if (!this._enabled || this._jumpGameActive.get() || !this._isAnimationVisible(this._visual) || !this._cursorPosition) {
			return;
		}

		const bounds = this._button.element.getBoundingClientRect();
		const facingDirection = this._facingController.update(this._cursorPosition[0], bounds.left + bounds.width / 2);
		if (this._button.element.dataset.facing !== facingDirection) {
			this._setFacingDirection(facingDirection);
			this._recordDirectionChange(facingDirection);
		}
		const [x, y] = getChatPetGazeDirection(
			this._cursorPosition[0],
			this._cursorPosition[1],
			bounds.left + bounds.width / 2,
			bounds.top + bounds.height / 2,
		);
		const gazeOffset = getChatPetEyeAccessoryGazeOffset([x, y]);
		if (this._gazeDirection?.[0] === x && this._gazeDirection[1] === y
			&& this._eyeAccessoryGazeOffset[0] === gazeOffset[0] && this._eyeAccessoryGazeOffset[1] === gazeOffset[1]) {
			return;
		}
		for (const pupil of this._pupils) {
			pupil.style.transform = `translate(${x * 2}px, ${y * 2}px)`;
		}
		this._gazeDirection = [x, y];
		this._eyeAccessoryGazeOffset = gazeOffset;
		this._redrawEyeAccessory?.();
	}

	private _snapFacingToCursor(): void {
		if (!this._cursorPosition) {
			return;
		}

		const bounds = this._button.element.getBoundingClientRect();
		this._setFacingDirection(this._facingController.snapToCursor(this._cursorPosition[0], bounds.left + bounds.width / 2));
	}

	private _setFacingDirection(direction: ChatPetFacingDirection): void {
		const changed = this._button.element.dataset.facing !== direction;
		this._facingController.setDirection(direction);
		this._button.element.dataset.facing = direction;
		if (changed) {
			this._redrawActiveFrame?.();
			this._updateSpeechBubblePosition();
		}
	}

	private _recordDirectionChange(direction: ChatPetFacingDirection): boolean {
		if (!this._enabled || this._isDead.get() || this._transientState.get() === 'dizzy') {
			return false;
		}
		if (!this._directionChangeController.record(direction, dom.getWindow(this._button.element).performance.now())) {
			return false;
		}

		this._setFacingDirection(direction);
		this._showTransientState('dizzy', false);
		status(localize('chatPet.dizzy', "The VS Code pet got dizzy"));
		return true;
	}

	private _startEnableAnimation(): void {
		this._button.element.classList.remove('hidden', 'exiting', 'entering');
		this._button.element.tabIndex = 0;
		this._restoreHorizontalPosition();
		this._setInitialVerticalPosition();
		this._button.element.getBoundingClientRect();
		this._gazeScheduler.schedule();
		if (!this._motionReduced) {
			this._button.element.classList.add('entering');
		}
	}

	private _restoreHorizontalPosition(): void {
		const bounds = this._getHorizontalBounds();
		if (!bounds) {
			return;
		}
		const position = this.chatPetService.horizontalPosition.get();
		const left = getChatPetRestoredHorizontalPosition(position, bounds.minimumLeft, bounds.maximumLeft);
		this._button.element.style.left = `${left}px`;
		this._button.element.style.right = 'auto';
		this._positionInitialized = true;
		this._hasCustomPosition = position !== undefined;
		this._horizontalAnchor = position === undefined
			? undefined
			: typeof position === 'number' ? getChatPetHorizontalAnchor(left, bounds.minimumLeft, bounds.maximumLeft) : position;
		if (typeof position === 'number' && this._horizontalAnchor) {
			this.chatPetService.setHorizontalPosition(this._horizontalAnchor);
		}
		this._updateSpeechBubblePosition();
	}

	private _startDisableAnimation(): void {
		this._stopJumpGame('immediate');
		this._clearPlatformOccupation();
		this._finishHostTransition();
		this._blinkController.setEnabled(false);
		if (this._button.element.classList.contains('throwing')) {
			this._finishThrow(false);
		}
		this._button.element.tabIndex = -1;
		this._button.element.classList.remove('entering');
		this._endSurfaceJump();
		if (this._motionReduced || this._button.element.classList.contains('hidden') || !this._isAnimationVisible(this._visual)) {
			this._finishDisable();
			return;
		}
		this._button.element.classList.add('exiting');
	}

	private _finishDisable(): void {
		this._stopJumpGame('immediate');
		this._fallThroughPlatform = undefined;
		this._dragMonitor.stopMonitoring(false);
		this._commitDragPosition();
		this._finishHostTransition();
		this._lastHostPosition = undefined;
		this._restingPlatform = undefined;
		if (this._button.element.classList.contains('throwing')) {
			this._finishThrow(false);
		}
		this._hopController.cancel();
		if (this._isDragging.get()) {
			this._isDragging.set(false, undefined);
		}
		this._throwAnimation.clear();
		this._throwBounceHandler = undefined;
		this._throwGeometryDirty = false;
		this._throwGeometryUnsettled = false;
		this._resetBounceCount();
		this._button.element.style.transform = '';
		this._button.element.classList.remove('bounce-impact', 'entering', 'exiting', 'falling', 'throwing', 'dragging', 'resisting', 'soft-resisting');
		this._endSurfaceJump();
		this._button.element.style.transitionDuration = '';
		this._button.element.classList.add('hidden');
		this._respawnEffectScheduler.cancel();
		this._respawnFallScheduler.cancel();
		this._respawnAnimation.clear();
		this._respawnEffect.container.classList.add('hidden');
		this._respawnPhase = 'none';
		this._respawnPosition = undefined;
		this._spriteAnimation.clear();
		this._speechAnimation.clear();
		this._redrawEyeAccessory = undefined;
		this._eyeAccessoryGazeOffset = [0, 0];
		this._eyeAccessoryVisible = false;
		this._eyeAccessoryContainer.classList.add('hidden');
		this._eyeAccessory.getContext('2d')?.clearRect(0, 0, this._eyeAccessory.width, this._eyeAccessory.height);
		this._speechBubble.container.classList.add('hidden');
		this._speechBubble.image.removeAttribute('src');
		this._pendingRender = undefined;
		this._pendingAccessorySwitch = undefined;
		this._renderGeneration++;
		this._accessoryGeneration++;
		this._activeSprite = undefined;
		this._activeSource = undefined;
		this._redrawActiveFrame = undefined;
		this._renderedState = undefined;
		this._directionChangeController.reset();
		for (const sprite of this._sprites) {
			sprite.container.classList.add('hidden');
			sprite.image.removeAttribute('src');
			sprite.activeAccessory = undefined;
			sprite.activeAccessoryImage = undefined;
			for (const accessoryImage of sprite.accessoryImages ?? []) {
				accessoryImage.removeAttribute('src');
			}
		}
	}

	private _showTransientState(state: ChatPetState, snapFacingToCursor = true): void {
		if (!this.chatPetService.enabled.get() || this._hostTransition.get()) {
			return;
		}
		if (this._transientState.get() === 'achievementUnlocked' && state !== 'achievementUnlocked') {
			return;
		}

		if (snapFacingToCursor) {
			this._snapFacingToCursor();
		}
		this._wake();
		const renderedState = state === 'yapping' && this._motionReduced ? 'yappingMouthOpen' : state;
		this._transientState.set(renderedState, undefined);
		if (renderedState === 'yappingMouthOpen' || renderedState === 'yapping') {
			this._transientScheduler.cancel();
		} else {
			this._transientScheduler.schedule(getTransientStateDuration(renderedState));
		}
		if (!this._isDragging.get() && this._transientState.get() === renderedState) {
			this._renderState(renderedState, true);
		}
	}

	private _wake(): void {
		this._dismissBounceResult();
		const wasSleeping = this._idleExpired.get() || this._renderedState === 'sleep';
		this._idleExpired.set(false, undefined);
		if (this._busy) {
			this._idleScheduler.cancel();
		} else {
			this._idleScheduler.schedule();
		}
		if (wasSleeping) {
			this._beginWakeAnimation();
		}
	}

	private _beginWakeAnimation(): ChatPetState | undefined {
		if (this._motionReduced) {
			return undefined;
		}

		this._transientState.set('waking', undefined);
		this._transientScheduler.schedule(WAKE_STATE_DURATION);
		return 'waking';
	}

	private _renderState(state: ChatPetState, restart = false, useStaticSprite = false, frameIndex?: number): void {
		if (state !== 'idle' || useStaticSprite) {
			this._facingController.setState(state, useStaticSprite);
		}
		const sources = getChatPetSpriteSources(this._variant)[state];
		const source = frameIndex !== undefined ? { ...sources.animated, frameDurations: [] } : this._motionReduced || useStaticSprite ? sources.reducedMotion : sources.animated;
		if (!restart && this._activeSprite && isChatPetImageSource(this._activeSprite.image, source.url) && this._activeSource?.frameDurations.length === source.frameDurations.length) {
			this._pendingRender = undefined;
			this._renderGeneration++;
			if (frameIndex !== undefined && this._activeFrameIndex !== frameIndex) {
				this._redrawActiveFrame?.(frameIndex);
			}
			this._button.element.dataset.state = state;
			this._renderedState = state;
			this._setRenderedFacingState(state, useStaticSprite);
			this._updateEyes(state);
			this._updateSpeechBubble(state, restart);
			if (state === 'idle') {
				this._showJumpGameRetry();
			}
			return;
		}

		if (!restart && this._pendingRender?.state === state && this._pendingRender.bodySource.url === source.url && this._pendingRender.bodySource.frameDurations.length === source.frameDurations.length) {
			this._pendingRender = { ...this._pendingRender, frameIndex };
			return;
		}

		const sprite = this._sprites.find(candidate => candidate !== this._activeSprite);
		if (!sprite) {
			return;
		}

		const accessorySource = this._getAccessoryImageSource();
		const cachedAccessoryImage = accessorySource
			? sprite.accessoryImages?.find(candidate => isChatPetImageSource(candidate, accessorySource.url) && candidate.complete && candidate.naturalWidth > 0)
			: undefined;
		const accessoryImage = accessorySource && !this._failedAccessorySources.has(accessorySource.url)
			? cachedAccessoryImage ?? sprite.accessoryImages?.find(candidate => candidate !== sprite.activeAccessoryImage)
			: undefined;
		const generation = ++this._renderGeneration;
		this._pendingRender = {
			generation,
			sprite,
			bodySource: source,
			accessorySource: accessoryImage ? accessorySource : undefined,
			accessoryImage,
			accessory: accessoryImage ? this._selectedAccessory : undefined,
			state,
			useStaticSprite,
			frameIndex,
		};
		setChatPetImageSource(sprite.image, source.url);
		if (accessoryImage && accessorySource && accessoryImage !== cachedAccessoryImage) {
			setChatPetImageSource(accessoryImage, accessorySource.url);
		}
	}

	private _getAccessoryImageSource(): IChatPetAccessoryImageSource | undefined {
		if (!this._selectedAccessory) {
			return undefined;
		}
		return getChatPetAccessoryImageSource(getChatPetAccessory(this._selectedAccessory));
	}

	private _hasAnimatedPropeller(): boolean {
		return this._selectedAccessory !== undefined && getChatPetAccessory(this._selectedAccessory).hasAnimatedPropeller === true;
	}

	private _onBodyImageLoad(sprite: ChatPetSpriteElement): void {
		if (sprite !== this._pendingRender?.sprite) {
			return;
		}
		this._tryCompletePendingRender();
	}

	private _onBodyImageError(sprite: ChatPetSpriteElement): void {
		const pendingRender = this._pendingRender;
		if (!pendingRender || pendingRender.sprite !== sprite || !isChatPetImageSource(sprite.image, pendingRender.bodySource.url)) {
			return;
		}
		this.logService.error(`[ChatPetWidget] Failed to load pet sprite: ${pendingRender.bodySource.url}`);
		this._pendingRender = undefined;
		this._finishHostTransition();
	}

	private _onAccessoryImageLoad(sprite: ChatPetSpriteElement, image: HTMLImageElement): void {
		if (this._pendingRender?.sprite === sprite && this._pendingRender.accessoryImage === image) {
			this._tryCompletePendingRender();
		}
		if (this._pendingAccessorySwitch?.sprite === sprite && this._pendingAccessorySwitch.image === image) {
			this._tryCompleteAccessorySwitch();
		}
	}

	private _onAccessoryImageError(sprite: ChatPetSpriteElement, image: HTMLImageElement): void {
		const pendingRender = this._pendingRender;
		if (pendingRender?.sprite === sprite && pendingRender.accessoryImage === image && pendingRender.accessorySource) {
			this._recordAccessoryFailure(pendingRender.accessorySource.url, 'load');
			this._pendingRender = {
				...pendingRender,
				accessorySource: undefined,
				accessoryImage: undefined,
				accessory: undefined,
			};
			this._tryCompletePendingRender();
		}
		const pendingSwitch = this._pendingAccessorySwitch;
		if (pendingSwitch?.sprite === sprite && pendingSwitch.image === image) {
			this._recordAccessoryFailure(pendingSwitch.source.url, 'load');
			this._completeAccessorySwitchWithoutAccessory(pendingSwitch);
		}
	}

	private _tryCompletePendingRender(): void {
		const pendingRender = this._pendingRender;
		if (!pendingRender || pendingRender.generation !== this._renderGeneration || !isChatPetImageSource(pendingRender.sprite.image, pendingRender.bodySource.url) || !pendingRender.sprite.image.complete || pendingRender.sprite.image.naturalWidth === 0) {
			return;
		}
		const frameHeight = pendingRender.bodySource.frameHeight ?? CHAT_PET_SOURCE_SIZE;
		const frameCount = pendingRender.bodySource.frameCount;
		if (!hasChatPetBodyImageDimensions(pendingRender.sprite.image, pendingRender.bodySource.frameWidth, frameHeight, frameCount)) {
			this.logService.error(`[ChatPetWidget] Invalid pet sprite dimensions: ${pendingRender.bodySource.url}`);
			this._pendingRender = undefined;
			this._finishHostTransition();
			return;
		}
		if (pendingRender.accessorySource && pendingRender.accessoryImage) {
			if (!isChatPetImageSource(pendingRender.accessoryImage, pendingRender.accessorySource.url) || !pendingRender.accessoryImage.complete || pendingRender.accessoryImage.naturalWidth === 0) {
				return;
			}
			if (!hasChatPetAccessoryImageDimensions(pendingRender.accessoryImage, pendingRender.accessorySource)) {
				this._recordAccessoryFailure(pendingRender.accessorySource.url, 'dimensions');
				this._pendingRender = {
					...pendingRender,
					accessorySource: undefined,
					accessoryImage: undefined,
					accessory: undefined,
				};
				this._tryCompletePendingRender();
				return;
			}
		}

		this._spriteAnimation.clear();
		const previousSprite = this._activeSprite;
		previousSprite?.container.classList.add('hidden');
		pendingRender.sprite.container.classList.remove('hidden');
		pendingRender.sprite.activeAccessory = pendingRender.accessory;
		pendingRender.sprite.activeAccessoryImage = pendingRender.accessoryImage;
		this._activeSprite = pendingRender.sprite;
		this._activeSource = pendingRender.bodySource;
		this._pendingAccessorySwitch = undefined;
		this._accessoryGeneration++;
		const state = pendingRender.state;
		this._startSpriteAnimation(
			pendingRender.bodySource,
			pendingRender.sprite,
			this._spriteAnimation,
			() => this._onSpriteAnimationComplete(pendingRender.sprite, state),
			false,
			frameIndex => {
				if (pendingRender.sprite === this._activeSprite) {
					this._updateEyes(state, frameIndex);
				}
			},
			state,
			pendingRender.frameIndex
		);
		this._button.element.dataset.state = state;
		if (state === 'yapping') {
			this._restartPropellerPoseAnimation();
		}
		this._renderedState = state;
		this._setRenderedFacingState(state, this._isDragging.get());
		this._updateEyes(state);
		this._updateSpeechBubble(state, true);
		this._pendingRender = undefined;
		this._clearUnusedAccessoryImages(pendingRender.sprite, pendingRender.accessorySource?.url);
		if (previousSprite) {
			if (!pendingRender.accessorySource || !previousSprite.activeAccessoryImage || !isChatPetImageSource(previousSprite.activeAccessoryImage, pendingRender.accessorySource.url)) {
				previousSprite.activeAccessory = undefined;
				previousSprite.activeAccessoryImage = undefined;
			}
			this._clearUnusedAccessoryImages(previousSprite, pendingRender.accessorySource?.url);
		}
		if (state === 'falling') {
			this._beginHostTransitionFall();
		} else if (state === 'idle') {
			this._showJumpGameRetry();
		}
	}

	private _switchAccessory(accessory: ChatPetAccessoryId | undefined): void {
		const pendingRender = this._pendingRender;
		if (pendingRender) {
			this._renderState(pendingRender.state, true, pendingRender.useStaticSprite, pendingRender.frameIndex);
		}
		const sprite = this._activeSprite;
		const bodySource = this._activeSource;
		const state = this._renderedState;
		const generation = ++this._accessoryGeneration;
		this._pendingAccessorySwitch = undefined;
		if (!sprite || !bodySource || !state) {
			return;
		}
		if (!accessory) {
			sprite.activeAccessory = undefined;
			sprite.activeAccessoryImage = undefined;
			this._clearAllAccessoryImages();
			this._redrawActiveFrame?.();
			return;
		}

		const source = getChatPetAccessoryImageSource(getChatPetAccessory(accessory));
		if (this._failedAccessorySources.has(source.url)) {
			sprite.activeAccessory = undefined;
			sprite.activeAccessoryImage = undefined;
			this._clearAllAccessoryImages();
			this._redrawActiveFrame?.();
			return;
		}
		const image = sprite.accessoryImages?.find(candidate => candidate !== sprite.activeAccessoryImage);
		if (!image) {
			return;
		}
		this._pendingAccessorySwitch = { generation, sprite, source, image, accessory };
		setChatPetImageSource(image, source.url);
	}

	private _tryCompleteAccessorySwitch(): void {
		const pendingSwitch = this._pendingAccessorySwitch;
		if (!pendingSwitch || pendingSwitch.generation !== this._accessoryGeneration || pendingSwitch.accessory !== this._selectedAccessory || !isChatPetImageSource(pendingSwitch.image, pendingSwitch.source.url) || !pendingSwitch.image.complete || pendingSwitch.image.naturalWidth === 0) {
			return;
		}
		if (!hasChatPetAccessoryImageDimensions(pendingSwitch.image, pendingSwitch.source)) {
			this._recordAccessoryFailure(pendingSwitch.source.url, 'dimensions');
			this._completeAccessorySwitchWithoutAccessory(pendingSwitch);
			return;
		}
		pendingSwitch.sprite.activeAccessory = pendingSwitch.accessory;
		pendingSwitch.sprite.activeAccessoryImage = pendingSwitch.image;
		this._pendingAccessorySwitch = undefined;
		this._clearAllAccessoryImages(source => source === pendingSwitch.source.url);
		this._redrawActiveFrame?.();
	}

	private _completeAccessorySwitchWithoutAccessory(pendingSwitch: ChatPetPendingAccessorySwitch): void {
		if (this._pendingAccessorySwitch !== pendingSwitch) {
			return;
		}
		pendingSwitch.sprite.activeAccessory = undefined;
		pendingSwitch.sprite.activeAccessoryImage = undefined;
		this._pendingAccessorySwitch = undefined;
		this._clearAllAccessoryImages();
		this._redrawActiveFrame?.();
	}

	private _recordAccessoryFailure(url: string, reason: 'load' | 'dimensions'): void {
		if (this._failedAccessorySources.has(url)) {
			return;
		}
		this._failedAccessorySources.add(url);
		this.logService.error(`[ChatPetWidget] Failed chat pet accessory ${reason === 'load' ? 'load' : 'dimension validation'}: ${url}`);
	}

	private _clearUnusedAccessoryImages(sprite: ChatPetSpriteElement, keepSourceUrl: string | undefined): void {
		for (const image of sprite.accessoryImages ?? []) {
			if (!keepSourceUrl || !isChatPetImageSource(image, keepSourceUrl)) {
				image.removeAttribute('src');
			}
		}
	}

	private _clearAllAccessoryImages(keepSource?: (source: string) => boolean): void {
		for (const sprite of this._sprites) {
			for (const image of sprite.accessoryImages ?? []) {
				const source = image.getAttribute('src');
				if (!source || !keepSource?.(source)) {
					image.removeAttribute('src');
					if (sprite.activeAccessoryImage === image) {
						sprite.activeAccessory = undefined;
						sprite.activeAccessoryImage = undefined;
					}
				}
			}
		}
	}

	private _setRenderedFacingState(state: ChatPetState, isDragging: boolean): void {
		this._facingController.setState(state, isDragging);
		if (!isDragging && doesChatPetStateTrackCursor(state)) {
			this._gazeScheduler.schedule();
		}
	}

	private _updateEyes(state: ChatPetState | undefined, frameIndex?: number): void {
		const tracksCursor = doesChatPetStateTrackCursor(state);
		const bodyFrame = frameIndex ?? this._activeSource?.accessoryRigFrame ?? this._activeFrameIndex;
		const blinking = doesChatPetStateBlink(state, bodyFrame);
		this._eyes.classList.toggle('tracking', tracksCursor);
		this._eyes.classList.toggle('blinking', blinking);
		this._eyes.classList.toggle('bobbed', !this._motionReduced && (state === 'idle' || state === 'rendering' || state === 'achievementUnlocked') && bodyFrame >= 20);
		this._blinkController.setEnabled(this._enabled && !this._motionReduced && !this._jumpGameActive.get() && this._isAnimationVisible(this._visual) && (tracksCursor || blinking));
		if (!tracksCursor && (this._eyeAccessoryGazeOffset[0] !== 0 || this._eyeAccessoryGazeOffset[1] !== 0)) {
			this._eyeAccessoryGazeOffset = [0, 0];
			this._redrawEyeAccessory?.();
		}
		if (blinking) {
			this._gazeDirection = undefined;
			for (const pupil of this._pupils) {
				pupil.style.transform = '';
			}
		}
	}

	private _onSpriteAnimationComplete(sprite: ChatPetSpriteElement, state: ChatPetState): void {
		if (sprite !== this._activeSprite) {
			return;
		}
		if (state === 'jump') {
			this._hopController.onAnimationComplete();
		}
	}

	private _startSpriteAnimation(source: ChatPetSpriteSource, sprite: ChatPetSpriteElement, animationDisposable: MutableDisposable<IDisposable>, onComplete?: () => void, reverse = false, onFrame?: (frameIndex: number) => void, state?: ChatPetState, initialFrame?: number, renderFrame?: (context: CanvasRenderingContext2D, frameIndex: number) => boolean): void {
		sprite.color = this._color;
		const { frameDurations } = source;
		const { image, canvas } = sprite;
		const displaySize = sprite === this._speechBubble ? 72 : sprite === this._respawnEffect ? this._getDisplaySize() : CHAT_PET_DISPLAY_SIZE;
		const frameHeight = source.frameHeight ?? CHAT_PET_SOURCE_SIZE;
		const displayScale = displaySize / CHAT_PET_SOURCE_SIZE;
		const displayWidth = source.frameWidth * displayScale;
		const displayHeight = frameHeight * displayScale;
		sprite.container.style.width = `${displayWidth}px`;
		sprite.container.style.height = `${displayHeight}px`;
		canvas.width = source.frameWidth;
		canvas.height = frameHeight;
		canvas.style.width = `${displayWidth}px`;
		canvas.style.height = `${displayHeight}px`;
		const context = canvas.getContext('2d');
		if (!context) {
			return;
		}
		context.imageSmoothingEnabled = false;
		let renderedFrameIndex = 0;
		const drawFrame = (animationFrameIndex: number) => {
			renderedFrameIndex = animationFrameIndex;
			const frameIndex = source.frameIndices?.[animationFrameIndex] ?? animationFrameIndex;
			const rendered = renderFrame?.(context, frameIndex);
			if (!rendered && state) {
				const activeAccessory = sprite.activeAccessory ? getChatPetAccessory(sprite.activeAccessory) : undefined;
				drawChatPetComposite(
					context,
					image,
					sprite.activeAccessoryImage,
					frameIndex,
					source.accessoryRigFrame ?? frameIndex,
					source.frameWidth,
					frameHeight,
					this._facingController.direction,
					state,
					source.fixedOrientationDecorations,
					false,
					activeAccessory?.eyeAccessoryMirrorsWithFacing !== false,
					activeAccessory?.coversAntennae === true,
					sprite.color,
					activeAccessory?.hasAnimatedPropeller === true,
				);
				this._drawPropeller(sprite.activeAccessory, sprite.activeAccessoryImage, source, state, source.accessoryRigFrame ?? frameIndex);
				this._drawEyeAccessory(sprite.activeAccessory, sprite.activeAccessoryImage, source, state, source.accessoryRigFrame ?? frameIndex);
			} else if (!rendered) {
				context.clearRect(0, 0, source.frameWidth, frameHeight);
				context.drawImage(getChatPetColoredSprite(image, sprite.color), frameIndex * source.frameWidth, 0, source.frameWidth, frameHeight, 0, 0, source.frameWidth, frameHeight);
			}
			if (sprite === this._activeSprite) {
				this._activeFrameIndex = frameIndex;
			}
			onFrame?.(frameIndex);
		};
		sprite.redrawFrame = () => {
			if (image.complete && image.naturalWidth > 0 && isChatPetImageSource(image, source.url)) {
				drawFrame(renderedFrameIndex);
			}
		};
		if (sprite === this._activeSprite) {
			this._eyes.style.color = getChatPetEyeColor(sprite.color);
			this._redrawActiveFrame = (frameIndex = renderedFrameIndex) => drawFrame(frameIndex);
			this._redrawEyeAccessory = state
				? () => this._drawEyeAccessory(sprite.activeAccessory, sprite.activeAccessoryImage, source, state, source.accessoryRigFrame ?? this._activeFrameIndex)
				: undefined;
		}
		const initialFrameIndex = initialFrame ?? (reverse && frameDurations.length > 0 ? frameDurations.length - 1 : 0);
		drawFrame(initialFrameIndex);
		if (frameDurations.length < 2) {
			return;
		}

		const targetWindow = dom.getWindow(canvas);
		const startTime = targetWindow.performance.now();
		let currentFrame = 0;
		let frameTimer: number | undefined;
		const animationDisposables = new DisposableStore();
		const clearFrameTimer = () => {
			if (frameTimer !== undefined) {
				targetWindow.clearTimeout(frameTimer);
				frameTimer = undefined;
			}
		};
		const scheduleFrame = (delay: number) => {
			clearFrameTimer();
			if (this._isAnimationVisible(sprite.container)) {
				frameTimer = targetWindow.setTimeout(updateFrame, Math.max(1, Math.ceil(delay)));
			}
		};
		const updateFrame = () => {
			frameTimer = undefined;
			if (!this._isAnimationVisible(sprite.container)) {
				return;
			}
			const frame = getChatPetAnimationFrame(frameDurations, targetWindow.performance.now() - startTime, source.iterations, reverse);
			if (frame.complete) {
				drawFrame(frame.frameIndex);
				animationDisposables.dispose();
				onComplete?.();
				return;
			}
			if (frame.frameIndex !== currentFrame) {
				currentFrame = frame.frameIndex;
				drawFrame(frame.frameIndex);
			}
			scheduleFrame(frame.nextFrameDelay);
		};
		animationDisposables.add(this._onDidChangeAnimationVisibility.event(() => {
			clearFrameTimer();
			if (this._isAnimationVisible(sprite.container)) {
				updateFrame();
			}
		}));
		animationDisposables.add(toDisposable(clearFrameTimer));
		scheduleFrame(frameDurations[initialFrameIndex]);
		animationDisposable.value = animationDisposables;
	}

	private _drawEyeAccessory(accessoryId: ChatPetAccessoryId | undefined, accessoryImage: HTMLImageElement | undefined, source: ChatPetSpriteSource, state: ChatPetState, rigFrameIndex: number): void {
		const frameHeight = source.frameHeight ?? CHAT_PET_SOURCE_SIZE;
		const visible = accessoryImage !== undefined && getChatPetAccessoryRigFrame(state, rigFrameIndex).rightEye !== undefined;
		if (visible !== this._eyeAccessoryVisible) {
			this._eyeAccessoryVisible = visible;
			this._eyeAccessoryContainer.classList.toggle('hidden', !visible);
		}
		if (!visible || !accessoryImage) {
			return;
		}

		const accessory = accessoryId ? getChatPetAccessory(accessoryId) : undefined;
		const mirrorsWithFacing = accessory?.eyeAccessoryMirrorsWithFacing !== false;
		const fixedOrientation = !mirrorsWithFacing;
		if (fixedOrientation !== this._eyeAccessoryFixedOrientation) {
			this._eyeAccessoryFixedOrientation = fixedOrientation;
			this._eyeAccessoryContainer.classList.toggle('fixed-orientation', fixedOrientation);
		}

		const dimensions = this._eyeAccessoryDimensions;
		if (!dimensions || dimensions.frameWidth !== source.frameWidth || dimensions.frameHeight !== frameHeight) {
			this._eyeAccessoryDimensions = { frameWidth: source.frameWidth, frameHeight };
			const displayScale = CHAT_PET_DISPLAY_SIZE / CHAT_PET_SOURCE_SIZE;
			this._eyeAccessory.width = source.frameWidth;
			this._eyeAccessory.height = frameHeight;
			this._eyeAccessoryContainer.style.width = `${source.frameWidth * displayScale}px`;
			this._eyeAccessoryContainer.style.height = `${frameHeight * displayScale}px`;
			this._eyeAccessory.style.width = `${source.frameWidth * displayScale}px`;
			this._eyeAccessory.style.height = `${frameHeight * displayScale}px`;
		}

		const context = this._eyeAccessory.getContext('2d');
		if (!context) {
			return;
		}
		context.imageSmoothingEnabled = false;
		const facingDirection = source.fixedOrientationDecorations || !mirrorsWithFacing ? this._facingController.direction : 'right';
		drawChatPetEyeAccessory(
			context,
			accessoryImage,
			state,
			rigFrameIndex,
			facingDirection,
			mirrorsWithFacing,
			mirrorsWithFacing ? undefined : this._eyeAccessoryGazeOffset,
		);
	}

	private _drawPropeller(accessoryId: ChatPetAccessoryId | undefined, accessoryImage: HTMLImageElement | undefined, source: ChatPetSpriteSource, state: ChatPetState, rigFrameIndex: number): void {
		const hasPropeller = accessoryId !== undefined && getChatPetAccessory(accessoryId).hasAnimatedPropeller === true;
		const frameHeight = source.frameHeight ?? CHAT_PET_SOURCE_SIZE;
		const bounds = getChatPetPropellerBounds(state, rigFrameIndex);
		const visible = hasPropeller && accessoryImage !== undefined && bounds !== undefined;
		this._propellerContainer.classList.toggle('hidden', !visible);
		if (!visible || !accessoryImage || !bounds) {
			this._propeller.getContext('2d')?.clearRect(0, 0, this._propeller.width, this._propeller.height);
			return;
		}

		const displayScale = CHAT_PET_DISPLAY_SIZE / CHAT_PET_SOURCE_SIZE;
		const transformOrigin = `${(bounds.x + bounds.width / 2) * displayScale}px ${(bounds.y + bounds.height / 2) * displayScale}px`;
		if (this._propeller.style.transformOrigin !== transformOrigin) {
			this._propeller.style.transformOrigin = transformOrigin;
		}
		if (this._propeller.width !== source.frameWidth || this._propeller.height !== frameHeight) {
			this._propeller.width = source.frameWidth;
			this._propeller.height = frameHeight;
			this._propellerPoseContainer.style.width = `${source.frameWidth * displayScale}px`;
			this._propellerPoseContainer.style.height = `${frameHeight * displayScale}px`;
			this._propeller.style.width = `${source.frameWidth * displayScale}px`;
			this._propeller.style.height = `${frameHeight * displayScale}px`;
		}
		const context = this._propeller.getContext('2d');
		if (context) {
			context.imageSmoothingEnabled = false;
			drawChatPetPropeller(context, accessoryImage, state, rigFrameIndex);
		}
	}

	private _restartPropellerPoseAnimation(): void {
		this._propellerPoseContainer.style.animation = 'none';
		void this._propellerPoseContainer.offsetWidth;
		this._propellerPoseContainer.style.animation = '';
	}

	private _updateSpeechBubble(state: ChatPetState | undefined, restart = false): void {
		this._updateSpeechBubblePosition();
		const visible = doesChatPetStateSpeak(state);
		const speechBubbleState = visible ? state as 'rendering' | 'achievementUnlocked' : undefined;
		const stateChanged = speechBubbleState !== this._speechBubbleState;
		this._speechBubbleState = speechBubbleState;
		this._speechBubble.container.classList.toggle('hidden', !visible);
		if (!visible) {
			this._speechAnimation.clear();
			return;
		}

		const sources = getSpeechSpriteSources(this._variant);
		const source = this._motionReduced ? sources.reducedMotion : sources.animated;
		if (!isChatPetImageSource(this._speechBubble.image, source.url)) {
			this._speechAnimation.clear();
			setChatPetImageSource(this._speechBubble.image, source.url);
			return;
		}
		if ((restart || stateChanged) && this._speechBubble.image.complete && this._speechBubble.image.naturalWidth > 0) {
			this._speechAnimation.clear();
			this._startSpriteAnimation(
				source,
				this._speechBubble,
				this._speechAnimation,
				undefined,
				false,
				() => {
					const context = this._speechBubble.canvas.getContext('2d');
					if (!context) {
						return;
					}
					if (state === 'achievementUnlocked') {
						drawChatPetAchievementStar(context, this._speechBubble.color);
					} else if (this._speechBubbleLeft) {
						mirrorChatPetSpeechBubbleDots(context);
					}
				},
			);
		}
	}

}
