/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

const CODICON_CAMERA = `<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M11 8C11 9.65685 9.65685 11 8 11C6.34315 11 5 9.65685 5 8C5 6.34315 6.34315 5 8 5C9.65685 5 11 6.34315 11 8ZM10 8C10 6.89543 9.10457 6 8 6C6.89543 6 6 6.89543 6 8C6 9.10457 6.89543 10 8 10C9.10457 10 10 9.10457 10 8ZM6.61803 2C6.04988 2 5.53048 2.321 5.27639 2.82918L4.69098 4H4C2.89543 4 2 4.89543 2 6V11C2 12.1046 2.89543 13 4 13H12C13.1046 13 14 12.1046 14 11V6C14 4.89543 13.1046 4 12 4H11.309L10.7236 2.82918C10.4695 2.321 9.95012 2 9.38197 2H6.61803ZM6.17082 3.27639C6.25552 3.107 6.42865 3 6.61803 3H9.38197C9.57135 3 9.74448 3.107 9.82918 3.27639L10.5528 4.72361C10.6375 4.893 10.8106 5 11 5H12C12.5523 5 13 5.44772 13 6V11C13 11.5523 12.5523 12 12 12H4C3.44772 12 3 11.5523 3 11V6C3 5.44772 3.44772 5 4 5H5C5.18939 5 5.36252 4.893 5.44721 4.72361L6.17082 3.27639Z"/></svg>`;
const CODICON_RECORD = `<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 12C10.2091 12 12 10.2091 12 8C12 5.79086 10.2091 4 8 4C5.79086 4 4 5.79086 4 8C4 10.2091 5.79086 12 8 12ZM8 1C4.13401 1 1 4.13401 1 8C1 11.866 4.13401 15 8 15C11.866 15 15 11.866 15 8C15 4.13401 11.866 1 8 1ZM2 8C2 4.68629 4.68629 2 8 2C11.3137 2 14 4.68629 14 8C14 11.3137 11.3137 14 8 14C4.68629 14 2 11.3137 2 8Z"/></svg>`;
const CODICON_CLOSE = `<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M13.85 13.1502C14.05 13.3502 14.05 13.6602 13.85 13.8602C13.75 13.9602 13.62 14.0102 13.5 14.0102C13.38 14.0102 13.24 13.9602 13.15 13.8602L8 8.71023L2.85 13.8602C2.75 13.9602 2.62 14.0102 2.5 14.0102C2.38 14.0102 2.24 13.9602 2.15 13.8602C1.95 13.6602 1.95 13.3502 2.15 13.1502L7.3 8.00023L2.15 2.85023C1.95 2.65023 1.95 2.34023 2.15 2.14023C2.35 1.94023 2.66 1.94023 2.86 2.14023L8.01 7.29023L13.16 2.14023C13.36 1.94023 13.67 1.94023 13.87 2.14023C14.07 2.34023 14.07 2.65023 13.87 2.85023L8.72 8.00023L13.87 13.1502H13.85Z"/></svg>`;
const CODICON_GRIPPER = `<svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M7 4C7 4.552 6.552 5 6 5C5.448 5 5 4.552 5 4C5 3.448 5.448 3 6 3C6.552 3 7 3.448 7 4ZM10 3C9.448 3 9 3.448 9 4C9 4.552 9.448 5 10 5C10.552 5 11 4.552 11 4C11 3.448 10.552 3 10 3ZM6 7C5.448 7 5 7.448 5 8C5 8.552 5.448 9 6 9C6.552 9 7 8.552 7 8C7 7.448 6.552 7 6 7ZM10 7C9.448 7 9 7.448 9 8C9 8.552 9.448 9 10 9C10.552 9 11 8.552 11 8C11 7.448 10.552 7 10 7ZM6 11C5.448 11 5 11.448 5 12C5 12.552 5.448 13 6 13C6.552 13 7 12.552 7 12C7 11.448 6.552 11 6 11ZM10 11C9.448 11 9 11.448 9 12C9 12.552 9.448 13 10 13C10.552 13 11 12.552 11 12C11 11.448 10.552 11 10 11Z"/></svg>`;
const CODICON_STOP = `<svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M12.5 3.5V12.5H3.5V3.5H12.5ZM12.5 2H3.5C2.672 2 2 2.672 2 3.5V12.5C2 13.328 2.672 14 3.5 14H12.5C13.328 14 14 13.328 14 12.5V3.5C14 2.672 13.328 2 12.5 2Z"/></svg>`;
const CODICON_PAUSE = `<svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M5.5 2.75V13.25C5.5 13.664 5.164 14 4.75 14C4.336 14 4 13.664 4 13.25V2.75C4 2.336 4.336 2 4.75 2C5.164 2 5.5 2.336 5.5 2.75ZM11.25 2C10.836 2 10.5 2.336 10.5 2.75V13.25C10.5 13.664 10.836 14 11.25 14C11.664 14 12 13.664 12 13.25V2.75C12 2.336 11.664 2 11.25 2Z"/></svg>`;
const CODICON_CONTINUE = `<svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M14.578 7.149L7.578 2.186C7.397 2.058 7.198 2 7.003 2C6.484 2 6 2.411 6 3.002V13.003C6 13.594 6.485 14.005 7.004 14.005C7.201 14.005 7.403 13.946 7.585 13.815L14.585 8.777C15.142 8.376 15.139 7.546 14.579 7.15L14.578 7.149ZM7.5 12.027V3.969L13.14 7.968L7.5 12.027ZM3.5 2.75V13.25C3.5 13.664 3.164 14 2.75 14C2.336 14 2 13.664 2 13.25V2.75C2 2.336 2.336 2 2.75 2C3.164 2 3.5 2.336 3.5 2.75Z"/></svg>`;

export const SELECTION_OVERLAY_HTML = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<style>
* { box-sizing: border-box; user-select: none; -webkit-user-select: none; }
html, body {
	margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden;
	background: transparent;
	font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
	font-size: 12px;
	color: #f3f3f3;
}
#bgCanvas, #uiCanvas { position: fixed; inset: 0; width: 100%; height: 100%; }
#bgCanvas { pointer-events: none; }
#uiCanvas { cursor: crosshair; }

#hudStack {
	position: fixed; top: 12px; left: 0; right: 0;
	display: flex; flex-direction: column; align-items: center; gap: 6px;
	pointer-events: none; z-index: 20;
}
#hudStack.at-bottom {
	top: auto; bottom: 12px; flex-direction: column-reverse;
}
#hudControls {
	display: inline-flex; align-items: center; gap: 8px;
	padding: 5px 12px;
	background: rgba(24, 24, 28, 0.92);
	backdrop-filter: blur(10px);
	border: 1px solid rgba(255, 255, 255, 0.14);
	border-radius: 999px;
	box-shadow: 0 6px 22px rgba(0, 0, 0, 0.45);
	pointer-events: auto;
	white-space: nowrap;
}
.imm-label {
	display: inline-flex; align-items: center; gap: 6px;
	cursor: pointer; font-size: 12px; font-weight: 500; color: #f3f3f3;
}
#chkImmediate {
	width: 14px; height: 14px; margin: 0; accent-color: #007acc; cursor: pointer;
}
#immediateActionSelect {
	background: rgba(255, 255, 255, 0.1);
	border: 1px solid rgba(255, 255, 255, 0.18);
	color: #ffffff; border-radius: 6px; padding: 2px 6px;
	font-size: 11px; font-weight: 600; cursor: pointer; outline: none;
}
#immediateActionSelect option { background: #1e1e1e; color: #ffffff; }
#hudHint {
	padding: 3px 10px;
	background: rgba(24, 24, 28, 0.8);
	backdrop-filter: blur(8px);
	border: 1px solid rgba(255, 255, 255, 0.1);
	border-radius: 999px;
	color: #d4d4d4; font-size: 11px;
	white-space: nowrap; pointer-events: none;
}
#hudHint kbd {
	display: inline-block; padding: 0 4px; border-radius: 3px;
	background: rgba(255, 255, 255, 0.12); border: 1px solid rgba(255, 255, 255, 0.16);
	font-family: inherit; font-size: 10px; color: #ffffff;
}

#dimBadge {
	position: fixed; display: none; z-index: 22;
	align-items: center; gap: 4px;
	padding: 2px 6px; border-radius: 5px;
	background: rgba(18, 18, 22, 0.92);
	border: 1px solid rgba(255, 255, 255, 0.18);
	color: #ffffff; font-size: 11px; font-weight: 600;
	font-variant-numeric: tabular-nums;
	box-shadow: 0 2px 8px rgba(0, 0, 0, 0.4);
	pointer-events: none;
}
#dimBadge.draggable { pointer-events: auto; cursor: move; }
#dimBadge .grip { display: none; opacity: 0.7; }
#dimBadge.draggable .grip { display: inline-flex; }
#sizeMenuBtn {
	display: none; align-items: center; justify-content: center;
	border: none; background: rgba(255, 255, 255, 0.1);
	color: #ffffff; border-radius: 4px;
	padding: 1px 5px; margin-left: 3px; cursor: pointer;
	font-size: 10px; line-height: 14px;
}
#sizeMenuBtn:hover { background: rgba(255, 255, 255, 0.22); }
#dimBadge.draggable #sizeMenuBtn { display: inline-flex; }

#sizeMenu {
	position: fixed; display: none; z-index: 30;
	min-width: 170px; padding: 4px;
	background: rgba(24, 24, 28, 0.96);
	backdrop-filter: blur(12px);
	border: 1px solid rgba(255, 255, 255, 0.18);
	border-radius: 8px;
	box-shadow: 0 10px 28px rgba(0, 0, 0, 0.6);
}
.size-menu-header {
	padding: 4px 8px 2px; font-size: 10px; font-weight: 600;
	text-transform: uppercase; letter-spacing: 0.04em; color: #9e9e9e;
}
.size-menu-sep { height: 1px; background: rgba(255, 255, 255, 0.12); margin: 4px 0; }
.size-menu-item {
	display: flex; align-items: center; justify-content: space-between; width: 100%;
	border: none; background: transparent; color: #f3f3f3;
	padding: 5px 8px; border-radius: 5px; cursor: pointer;
	font-size: 11px; text-align: left;
}
.size-menu-item:hover { background: rgba(255, 255, 255, 0.14); }
.size-menu-item.active { background: #007acc; color: #ffffff; }
.size-menu-item .sub { opacity: 0.65; font-size: 10px; }

#loupe {
	position: fixed; display: none; pointer-events: none; z-index: 16;
	background: rgba(18, 18, 22, 0.94);
	border: 1px solid rgba(255, 255, 255, 0.22);
	border-radius: 8px; padding: 4px;
	box-shadow: 0 6px 20px rgba(0, 0, 0, 0.55);
}
#loupeCanvas { display: block; width: 110px; height: 110px; border-radius: 4px; image-rendering: pixelated; }
#loupeInfo {
	margin-top: 4px; text-align: center; font-size: 10px;
	font-family: ui-monospace, SFMono-Regular, Consolas, monospace; color: #d4d4d4;
}

#actionBar {
	position: fixed; display: none; z-index: 25;
	align-items: center; gap: 4px;
	padding: 4px 6px;
	background: rgba(24, 24, 28, 0.94);
	backdrop-filter: blur(12px);
	border: 1px solid rgba(255, 255, 255, 0.16);
	border-radius: 8px;
	box-shadow: 0 8px 28px rgba(0, 0, 0, 0.55);
	white-space: nowrap;
}
.act-btn {
	border: 1px solid rgba(255, 255, 255, 0.12);
	background: rgba(255, 255, 255, 0.08);
	color: #f3f3f3; height: 28px; min-width: 28px; padding: 0 7px;
	border-radius: 6px; cursor: pointer;
	font-size: 12px; font-weight: 500;
	display: inline-flex; align-items: center; justify-content: center; gap: 4px;
}
.act-btn:hover { background: rgba(255, 255, 255, 0.18); }
.act-btn.primary { background: #007acc; border-color: #1f8ad2; color: #ffffff; }
.act-btn.primary:hover { background: #1084d8; }
.act-btn.record { background: #c53030; border-color: #e53e3e; color: #ffffff; }
.act-btn.record:hover { background: #d93838; }
.bar-sep { width: 1px; height: 18px; background: rgba(255, 255, 255, 0.14); margin: 0 2px; }
#formatSelect {
	height: 28px; background: rgba(255, 255, 255, 0.1);
	border: 1px solid rgba(255, 255, 255, 0.16);
	color: #ffffff; border-radius: 6px; padding: 0 6px;
	font-size: 11px; cursor: pointer; outline: none;
}
#formatSelect option { background: #1e1e1e; color: #ffffff; }
</style>
</head>
<body>
<canvas id="bgCanvas"></canvas>
<canvas id="uiCanvas"></canvas>

<div id="hudStack">
	<div id="hudControls">
		<label class="imm-label" for="chkImmediate">
			<input type="checkbox" id="chkImmediate" tabindex="-1">
			<span>Take</span>
		</label>
		<select id="immediateActionSelect" tabindex="-1" title="Action when taking immediately">
			<option value="screenshot">Screenshot</option>
			<option value="video">Video</option>
		</select>
		<label class="imm-label" for="chkImmediate"><span>immediately</span></label>
	</div>
	<div id="hudHint"></div>
</div>

<div id="dimBadge">
	<span class="grip">${CODICON_GRIPPER}</span>
	<span id="dimText"></span>
	<button id="sizeMenuBtn" tabindex="-1" title="Fixed size or aspect ratio">&#9662;</button>
</div>

<div id="sizeMenu">
	<div class="size-menu-header">Aspect Ratio</div>
	<button class="size-menu-item active" data-ratio="free" tabindex="-1"><span>Free</span><span class="sub">Unlocked</span></button>
	<button class="size-menu-item" data-ratio="16:9" tabindex="-1"><span>16:9</span><span class="sub">Widescreen</span></button>
	<button class="size-menu-item" data-ratio="4:3" tabindex="-1"><span>4:3</span><span class="sub">Classic</span></button>
	<button class="size-menu-item" data-ratio="1:1" tabindex="-1"><span>1:1</span><span class="sub">Square</span></button>
	<button class="size-menu-item" data-ratio="9:16" tabindex="-1"><span>9:16</span><span class="sub">Vertical</span></button>
	<div class="size-menu-sep"></div>
	<div class="size-menu-header">Fixed Size</div>
	<button class="size-menu-item" data-size="1920x1080" tabindex="-1"><span>1920 &#215; 1080</span><span class="sub">1080p</span></button>
	<button class="size-menu-item" data-size="1280x720" tabindex="-1"><span>1280 &#215; 720</span><span class="sub">720p</span></button>
	<button class="size-menu-item" data-size="1024x768" tabindex="-1"><span>1024 &#215; 768</span><span class="sub">XGA</span></button>
	<button class="size-menu-item" data-size="800x600" tabindex="-1"><span>800 &#215; 600</span><span class="sub">Compact</span></button>
	<button class="size-menu-item" data-size="640x480" tabindex="-1"><span>640 &#215; 480</span><span class="sub">Small</span></button>
</div>

<div id="loupe">
	<canvas id="loupeCanvas" width="110" height="110"></canvas>
	<div id="loupeInfo"></div>
</div>

<div id="actionBar">
	<button class="act-btn primary" id="btnScreenshot" tabindex="-1" title="Take Screenshot (Ctrl+S)">${CODICON_CAMERA}</button>
	<span class="bar-sep"></span>
	<button class="act-btn record" id="btnRecord" tabindex="-1" title="Record Video (Ctrl+R)">${CODICON_RECORD}</button>
	<span class="bar-sep"></span>
	<button class="act-btn" id="btnCancel" tabindex="-1" title="Close">${CODICON_CLOSE}</button>
</div>

<script>
'use strict';

// --- Lightweight reactive observable primitives (mirrors VS Code observables: obs / derived / autorun / batch) ---
let _tracking = null;
let _batchDepth = 0;
const _pendingEffects = new Set();

function obs(initial) {
	let value = initial;
	const subs = new Set();
	return {
		get() {
			if (_tracking) { subs.add(_tracking); }
			return value;
		},
		set(next) {
			if (Object.is(value, next)) { return; }
			value = next;
			if (_batchDepth > 0) {
				for (const s of subs) { _pendingEffects.add(s); }
			} else {
				for (const s of Array.from(subs)) { s(); }
			}
		}
	};
}

function derived(compute) {
	return { get: compute };
}

function autorun(fn) {
	const run = () => {
		const prev = _tracking;
		_tracking = run;
		try { fn(); } finally { _tracking = prev; }
	};
	run();
}

function batch(fn) {
	_batchDepth++;
	try { fn(); } finally {
		_batchDepth--;
		if (_batchDepth === 0) {
			const toRun = Array.from(_pendingEffects);
			_pendingEffects.clear();
			for (const s of toRun) { s(); }
		}
	}
}

// --- Main-process message bridge ---
const __msgQueue = [];
let __msgResolve = null;
function postToMain(msg) {
	if (__msgResolve) { const r = __msgResolve; __msgResolve = null; r(msg); }
	else { __msgQueue.push(msg); }
}
window.__nextMessage = () => __msgQueue.length ? Promise.resolve(__msgQueue.shift()) : new Promise(r => { __msgResolve = r; });

// --- DOM refs ---
const bgCanvas = document.getElementById('bgCanvas');
const bgCtx = bgCanvas.getContext('2d', { willReadFrequently: true });
const uiCanvas = document.getElementById('uiCanvas');
const uiCtx = uiCanvas.getContext('2d');
const hudStack = document.getElementById('hudStack');
const hudControls = document.getElementById('hudControls');
const chkImmediate = document.getElementById('chkImmediate');
const immediateActionSelect = document.getElementById('immediateActionSelect');
const hudHint = document.getElementById('hudHint');
const dimBadge = document.getElementById('dimBadge');
const dimText = document.getElementById('dimText');
const sizeMenuBtn = document.getElementById('sizeMenuBtn');
const sizeMenu = document.getElementById('sizeMenu');
const loupe = document.getElementById('loupe');
const loupeCanvas = document.getElementById('loupeCanvas');
const loupeCtx = loupeCanvas.getContext('2d');
const loupeInfo = document.getElementById('loupeInfo');
const actionBar = document.getElementById('actionBar');
const btnScreenshot = document.getElementById('btnScreenshot');
const btnRecord = document.getElementById('btnRecord');
const btnCancel = document.getElementById('btnCancel');

// --- Reactive overlay state ---
const state = {
	cfg: obs(null),
	immediate: obs(false),
	immediateAction: obs('screenshot'), // 'screenshot' | 'video'
	rect: obs(null), // { x, y, width, height }
	placed: obs(false),
	interaction: obs(null), // { type, handle?, startX, startY, origRect, lastX, lastY, clickWindow? }
	windowRects: obs([]),
	hoveredWindow: obs(null),
	bgImageLoaded: obs(false),
	lockedAspect: obs(null), // { ratio, label } | null
	sizeMenuOpen: obs(false),
	cursor: obs({ x: -1, y: -1 }),
	hudPosition: obs('top'), // 'top' | 'bottom'
};

const isFrozen = derived(() => state.immediate.get() && state.immediateAction.get() === 'screenshot');
const isLivePlaced = derived(() => {
	const r = state.rect.get();
	return !state.immediate.get() && state.placed.get() && !!r && r.width >= 4 && r.height >= 4;
});

let ctrlDown = false;
let altDown = false;
let dragAbortedByEsc = false;
let lastSentIgnore = false;
let lastSentPlaced = false;
let lastSentDragging = false;
let lastSentShapeKey = '';

const HANDLE_SIZE = 8;
const HANDLE_HIT = 10;
const BORDER_OUTER_HIT = 6;

function clamp(v, min, max) { return Math.max(min, Math.min(max, v)); }
function normalizeRect(x1, y1, x2, y2) {
	return { x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1) };
}
function rectsIntersect(a, b, pad) {
	return a.x < b.x + b.width + pad && a.x + a.width + pad > b.x && a.y < b.y + b.height + pad && a.y + a.height + pad > b.y;
}
function getHandles(r) {
	const cx = r.x + r.width / 2, cy = r.y + r.height / 2, rx = r.x + r.width, by = r.y + r.height;
	return [
		{ id: 'nw', x: r.x, y: r.y, cursor: 'nwse-resize' },
		{ id: 'n', x: cx, y: r.y, cursor: 'ns-resize' },
		{ id: 'ne', x: rx, y: r.y, cursor: 'nesw-resize' },
		{ id: 'e', x: rx, y: cy, cursor: 'ew-resize' },
		{ id: 'se', x: rx, y: by, cursor: 'nwse-resize' },
		{ id: 's', x: cx, y: by, cursor: 'ns-resize' },
		{ id: 'sw', x: r.x, y: by, cursor: 'nesw-resize' },
		{ id: 'w', x: r.x, y: cy, cursor: 'ew-resize' },
	];
}
function hitTestHandle(px, py, r) {
	for (const h of getHandles(r)) {
		if (Math.abs(px - h.x) <= HANDLE_HIT && Math.abs(py - h.y) <= HANDLE_HIT) { return h; }
	}
	return null;
}
function hitTestBorder(px, py, r) {
	const inOuter = px >= r.x - BORDER_OUTER_HIT && px <= r.x + r.width + BORDER_OUTER_HIT && py >= r.y - BORDER_OUTER_HIT && py <= r.y + r.height + BORDER_OUTER_HIT;
	const inRect = px >= r.x && px <= r.x + r.width && py >= r.y && py <= r.y + r.height;
	return inOuter && !inRect;
}
function isPointOverElement(px, py, el, pad) {
	if (!el || el.style.display === 'none') { return false; }
	const r = el.getBoundingClientRect();
	return r.width > 0 && r.height > 0 && px >= r.left - pad && px <= r.right + pad && py >= r.top - pad && py <= r.bottom + pad;
}
function findWindowAtPoint(px, py) {
	if (px < 0 || py < 0) { return null; }
	for (const w of state.windowRects.get()) {
		if (px >= w.x && px <= w.x + w.width && py >= w.y && py <= w.y + w.height) { return w; }
	}
	return null;
}

// --- Reactive effects (autoruns) ---

// 1. Sync HUD controls, hint text, frozen backdrop visibility, and main-process state flags
autorun(() => {
	const imm = state.immediate.get();
	const act = state.immediateAction.get();
	const placed = state.placed.get();
	const inter = state.interaction.get();
	const hw = state.hoveredWindow.get();
	const frozen = isFrozen.get();
	const dragging = !!inter;

	chkImmediate.checked = imm;
	immediateActionSelect.value = act;
	// Once dragging has started or a frame is placed, hide the immediate checkbox so it doesn't confuse.
	hudControls.style.display = (placed || dragging) ? 'none' : 'inline-flex';
	bgCanvas.style.display = (frozen && state.bgImageLoaded.get()) ? 'block' : 'none';

	if (inter && inter.type === 'draw') {
		hudHint.style.display = 'block';
		hudHint.innerHTML = 'Hold <kbd>Ctrl</kbd> to move &middot; <kbd>Esc</kbd> cancel';
	} else if (placed) {
		hudHint.style.display = 'none';
	} else if (imm) {
		hudHint.style.display = 'block';
		const verb = act === 'video' ? 'record' : 'capture';
		hudHint.innerHTML = (hw ? 'Click window or drag' : 'Drag') + ' to ' + verb + ' immediately &middot; <kbd>Ctrl+I</kbd> place frame &middot; <kbd>Esc</kbd> cancel';
	} else {
		hudHint.style.display = 'block';
		hudHint.innerHTML = (hw ? 'Click window or drag' : 'Drag') + ' to place frame &middot; <kbd>Ctrl+I</kbd> immediate &middot; <kbd>Esc</kbd> cancel';
	}

	if (placed !== lastSentPlaced) {
		lastSentPlaced = placed;
		postToMain({ type: 'placed-changed', placed });
	}
	if (dragging !== lastSentDragging) {
		lastSentDragging = dragging;
		postToMain({ type: 'dragging-changed', dragging });
	}
});

// 2. Smart HUD dodge (top <-> bottom) when rect intersects HUD
autorun(() => {
	const r = state.rect.get();
	if (hudStack.style.display === 'none' || !r || r.width < 4 || r.height < 4) {
		hudStack.classList.toggle('at-bottom', state.hudPosition.get() === 'bottom');
		return;
	}
	const cRect = hudControls.getBoundingClientRect();
	const hRect = hudHint.getBoundingClientRect();
	const hudW = Math.max(cRect.width, hRect.width, 240);
	const hudH = (cRect.height || 30) + 6 + (hRect.height || 22);
	const hudLeft = (window.innerWidth - hudW) / 2;
	const topBox = { x: hudLeft, y: 12, width: hudW, height: hudH };
	const bottomBox = { x: hudLeft, y: window.innerHeight - 12 - hudH, width: hudW, height: hudH };
	const hitsTop = rectsIntersect(r, topBox, 8);
	const hitsBottom = rectsIntersect(r, bottomBox, 8);
	let pos = state.hudPosition.get();
	if (pos === 'top' && hitsTop && !hitsBottom) { pos = 'bottom'; }
	else if (pos === 'bottom' && hitsBottom && !hitsTop) { pos = 'top'; }
	state.hudPosition.set(pos);
	hudStack.classList.toggle('at-bottom', pos === 'bottom');
});

// 3. Render selection canvas, action bar, dim badge (never overlapping), and loupe
autorun(() => {
	const cfg = state.cfg.get();
	const imm = state.immediate.get();
	const r = state.rect.get();
	const placed = state.placed.get();
	const livePlaced = isLivePlaced.get();
	const inter = state.interaction.get();
	const hw = state.hoveredWindow.get();
	const frozen = isFrozen.get();
	const bgReady = state.bgImageLoaded.get();
	const locked = state.lockedAspect.get();
	const cur = state.cursor.get();
	// In non-immediate mode, show the full frame chrome (handles, buttons, size control) live during dragging too!
	const showFrameChrome = !imm && !!r && r.width >= 4 && r.height >= 4;

	const dpr = window.devicePixelRatio || 1;
	const w = window.innerWidth, h = window.innerHeight;
	if (uiCanvas.width !== Math.round(w * dpr) || uiCanvas.height !== Math.round(h * dpr)) {
		uiCanvas.width = Math.round(w * dpr);
		uiCanvas.height = Math.round(h * dpr);
	}
	uiCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
	uiCtx.clearRect(0, 0, w, h);

	if (frozen) {
		uiCtx.fillStyle = 'rgba(0, 0, 0, 0.42)';
		uiCtx.fillRect(0, 0, w, h);
	}

	if (r && r.width >= 1 && r.height >= 1) {
		if (frozen) { uiCtx.clearRect(r.x, r.y, r.width, r.height); }
		uiCtx.strokeStyle = '#3794ff';
		uiCtx.lineWidth = 2;
		uiCtx.strokeRect(r.x - 1, r.y - 1, r.width + 2, r.height + 2);

		if (inter && inter.type === 'draw' && imm && r.width > 60 && r.height > 60) {
			uiCtx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
			uiCtx.lineWidth = 1;
			uiCtx.beginPath();
			uiCtx.moveTo(r.x + r.width / 3, r.y); uiCtx.lineTo(r.x + r.width / 3, r.y + r.height);
			uiCtx.moveTo(r.x + r.width * 2 / 3, r.y); uiCtx.lineTo(r.x + r.width * 2 / 3, r.y + r.height);
			uiCtx.moveTo(r.x, r.y + r.height / 3); uiCtx.lineTo(r.x + r.width, r.y + r.height / 3);
			uiCtx.moveTo(r.x, r.y + r.height * 2 / 3); uiCtx.lineTo(r.x + r.width, r.y + r.height * 2 / 3);
			uiCtx.stroke();
		}

		if (placed || showFrameChrome) {
			for (const handle of getHandles(r)) {
				uiCtx.fillStyle = '#ffffff';
				uiCtx.strokeStyle = '#007acc';
				uiCtx.lineWidth = 1.5;
				uiCtx.fillRect(handle.x - HANDLE_SIZE / 2, handle.y - HANDLE_SIZE / 2, HANDLE_SIZE, HANDLE_SIZE);
				uiCtx.strokeRect(handle.x - HANDLE_SIZE / 2, handle.y - HANDLE_SIZE / 2, HANDLE_SIZE, HANDLE_SIZE);
			}
		}
	} else if (!placed && !inter && hw) {
		if (frozen) { uiCtx.clearRect(hw.x, hw.y, hw.width, hw.height); }
		else { uiCtx.fillStyle = 'rgba(55, 148, 255, 0.08)'; uiCtx.fillRect(hw.x, hw.y, hw.width, hw.height); }
		uiCtx.strokeStyle = '#3794ff';
		uiCtx.lineWidth = 2;
		uiCtx.strokeRect(hw.x + 1, hw.y + 1, Math.max(0, hw.width - 2), Math.max(0, hw.height - 2));
	}

	// Position floating action bar FIRST so dimBadge can avoid overlapping it cleanly.
	let barBox = null;
	if (!placed && !showFrameChrome) {
		actionBar.style.display = 'none';
	} else {
		actionBar.style.display = 'flex';
		actionBar.style.pointerEvents = inter ? 'none' : 'auto';
		const barRect = actionBar.getBoundingClientRect();
		const margin = 10;
		const left = Math.round(clamp(r.x + r.width / 2 - barRect.width / 2, 12, w - barRect.width - 12));
		let top = Math.round(r.y + r.height + margin);
		if (top + barRect.height + 12 > h) { top = Math.round(r.y - barRect.height - margin); }
		if (top < 12) { top = Math.round(clamp(r.y + r.height - barRect.height - margin, 12, h - barRect.height - 12)); }
		actionBar.style.left = left + 'px';
		actionBar.style.top = top + 'px';
		barBox = { x: left, y: top, width: barRect.width, height: barRect.height };
	}

	// Dimensions badge (avoid overlapping actionBar at top or bottom!)
	const displayRect = (r && r.width >= 2 && r.height >= 2) ? r : (!placed && !inter ? hw : null);
	if (!displayRect) {
		dimBadge.style.display = 'none';
	} else {
		const pw = Math.round(displayRect.width * (cfg ? cfg.scaleX : 1));
		const ph = Math.round(displayRect.height * (cfg ? cfg.scaleY : 1));
		const dw = Math.round(displayRect.width), dh = Math.round(displayRect.height);
		let label = (cfg && Math.abs(cfg.scaleX - 1) > 0.01) ? (dw + ' \u00d7 ' + dh + ' (' + pw + '\u00d7' + ph + 'px)') : (dw + ' \u00d7 ' + dh);
		if (locked && r) { label += ' \u00b7 ' + locked.label; }
		if (!r && displayRect.title) {
			const shortTitle = displayRect.title.length > 36 ? displayRect.title.slice(0, 35) + '\u2026' : displayRect.title;
			label += ' \u00b7 ' + shortTitle;
		}
		dimText.textContent = label;
		dimBadge.classList.toggle('draggable', livePlaced || showFrameChrome);
		dimBadge.style.pointerEvents = inter ? 'none' : (livePlaced ? 'auto' : 'none');
		dimBadge.style.display = 'inline-flex';
		const bRect = dimBadge.getBoundingClientRect();
		let left = Math.round(clamp(displayRect.x, 8, w - bRect.width - 8));
		let top = Math.round(displayRect.y - bRect.height - 8);
		if (top < 12) { top = Math.round(displayRect.y + 8); }
		const dimBox = { x: left, y: top, width: bRect.width, height: bRect.height };
		if (barBox && rectsIntersect(dimBox, barBox, 6)) {
			// Try placing to the left of actionBar on the same row, then above actionBar, then inside top-left of rect.
			const leftBesideBar = Math.round(barBox.x - bRect.width - 8);
			const aboveBar = Math.round(barBox.y - bRect.height - 6);
			if (leftBesideBar >= 8) {
				left = leftBesideBar;
				top = Math.round(barBox.y + (barBox.height - bRect.height) / 2);
			} else if (aboveBar >= 12) {
				top = aboveBar;
			} else {
				top = Math.round(clamp(displayRect.y + 8, 12, h - bRect.height - 12));
				if (rectsIntersect({ x: left, y: top, width: bRect.width, height: bRect.height }, barBox, 6)) {
					left = Math.round(clamp(barBox.x + barBox.width + 8, 8, w - bRect.width - 8));
				}
			}
		}
		dimBadge.style.left = left + 'px';
		dimBadge.style.top = top + 'px';
	}

	// Loupe (only in frozen screenshot mode once snapshot is ready)
	if (!frozen || !bgReady || placed || cur.x < 0 || cur.y < 0) {
		loupe.style.display = 'none';
	} else {
		const px = Math.floor(cur.x * (bgCanvas.width / w));
		const py = Math.floor(cur.y * (bgCanvas.height / h));
		const half = 5, grid = half * 2 + 1;
		loupeCtx.imageSmoothingEnabled = false;
		loupeCtx.clearRect(0, 0, 110, 110);
		loupeCtx.drawImage(bgCanvas, px - half, py - half, grid, grid, 0, 0, 110, 110);
		loupeCtx.strokeStyle = 'rgba(255,255,255,0.9)'; loupeCtx.lineWidth = 1; loupeCtx.strokeRect(50.5, 50.5, 9, 9);
		loupeCtx.strokeStyle = 'rgba(0,0,0,0.7)'; loupeCtx.strokeRect(49.5, 49.5, 11, 11);
		let hex = '';
		try {
			const d = bgCtx.getImageData(clamp(px, 0, bgCanvas.width - 1), clamp(py, 0, bgCanvas.height - 1), 1, 1).data;
			hex = '#' + [d[0], d[1], d[2]].map(v => v.toString(16).padStart(2, '0')).join('').toUpperCase();
		} catch {}
		loupeInfo.textContent = Math.round(cur.x) + ',' + Math.round(cur.y) + (hex ? ' ' + hex : '');
		loupe.style.display = 'block';
		const offset = 22;
		let lx = cur.x + offset, ly = cur.y + offset;
		if (lx + 124 > w) { lx = cur.x - 124 - offset; }
		if (ly + 144 > h) { ly = cur.y - 144 - offset; }
		loupe.style.left = Math.round(clamp(lx, 8, w - 126)) + 'px';
		loupe.style.top = Math.round(clamp(ly, 76, h - 146)) + 'px';
	}
});

// 4. Native click-through: on Windows use Win32 SetWindowRgn (win.setShape) so the overlay physically
//    does NOT exist over the underlying app (zero mouse hook, zero crosshair flicker, native double-click!).
//    On macOS fall back to setIgnoreMouseEvents(true, { forward: true }).
function pushElementShapeRect(out, el, pad) {
	if (!el || el.style.display === 'none') { return; }
	const b = el.getBoundingClientRect();
	if (b.width <= 0 || b.height <= 0) { return; }
	out.push({
		x: Math.max(0, Math.floor(b.left - pad)),
		y: Math.max(0, Math.floor(b.top - pad)),
		width: Math.ceil(b.width + pad * 2),
		height: Math.ceil(b.height + pad * 2),
	});
}

autorun(() => {
	const cfg = state.cfg.get();
	const inter = state.interaction.get();
	const livePlaced = isLivePlaced.get();
	const menuOpen = state.sizeMenuOpen.get();
	const r = state.rect.get();

	if (cfg && cfg.useWindowShape) {
		if (!inter && livePlaced && r) {
			const shapes = [];
			const pad = BORDER_OUTER_HIT;
			// 4 outer border strips strictly outside rect
			shapes.push({ x: Math.max(0, r.x - pad), y: Math.max(0, r.y - pad), width: r.width + pad * 2, height: pad });
			shapes.push({ x: Math.max(0, r.x - pad), y: r.y + r.height, width: r.width + pad * 2, height: pad });
			shapes.push({ x: Math.max(0, r.x - pad), y: r.y, width: pad, height: r.height });
			shapes.push({ x: r.x + r.width, y: r.y, width: pad, height: r.height });
			// 8 resize handle squares
			for (const h of getHandles(r)) {
				shapes.push({ x: Math.max(0, Math.floor(h.x - HANDLE_HIT)), y: Math.max(0, Math.floor(h.y - HANDLE_HIT)), width: HANDLE_HIT * 2, height: HANDLE_HIT * 2 });
			}
			pushElementShapeRect(shapes, actionBar, 2);
			pushElementShapeRect(shapes, dimBadge, 2);
			if (menuOpen) { pushElementShapeRect(shapes, sizeMenu, 2); }
			const key = JSON.stringify(shapes);
			if (key !== lastSentShapeKey) {
				lastSentShapeKey = key;
				postToMain({ type: 'set-shape', shapeRects: shapes });
			}
		} else if (lastSentShapeKey !== '') {
			lastSentShapeKey = '';
			postToMain({ type: 'set-shape', shapeRects: [] });
		}
		return;
	}

	const cur = state.cursor.get();
	let ignore = false;
	if (!inter && livePlaced && !menuOpen) {
		const overHud = hudControls.style.display !== 'none' && isPointOverElement(cur.x, cur.y, hudControls, 4);
		const overBar = isPointOverElement(cur.x, cur.y, actionBar, 4);
		const overDim = isPointOverElement(cur.x, cur.y, dimBadge, 4);
		const overMenu = isPointOverElement(cur.x, cur.y, sizeMenu, 4);
		const overHandle = !!r && !!hitTestHandle(cur.x, cur.y, r);
		const overBorder = !!r && hitTestBorder(cur.x, cur.y, r);
		ignore = !(overHud || overBar || overDim || overMenu || overHandle || overBorder);
	}
	if (ignore !== lastSentIgnore) {
		lastSentIgnore = ignore;
		postToMain({ type: 'set-ignore-mouse', ignore });
	}
});

// --- Helpers & Host Entrypoints ---
function loadSnapshotImage(dataUrl) {
	return new Promise(resolve => {
		const img = new Image();
		img.onload = () => {
			bgCanvas.width = img.naturalWidth;
			bgCanvas.height = img.naturalHeight;
			bgCtx.drawImage(img, 0, 0);
			state.bgImageLoaded.set(true);
			resolve();
		};
		img.onerror = () => resolve();
		img.src = dataUrl;
	});
}

function closeSizeMenu() {
	if (!state.sizeMenuOpen.get()) { return; }
	sizeMenu.style.display = 'none';
	state.sizeMenuOpen.set(false);
}

function openSizeMenu() {
	sizeMenu.style.display = 'block';
	const bRect = dimBadge.getBoundingClientRect();
	const mRect = sizeMenu.getBoundingClientRect();
	const left = clamp(bRect.left, 8, window.innerWidth - mRect.width - 8);
	let top = bRect.bottom + 6;
	if (top + mRect.height + 8 > window.innerHeight) { top = Math.max(8, bRect.top - mRect.height - 6); }
	sizeMenu.style.left = Math.round(left) + 'px';
	sizeMenu.style.top = Math.round(top) + 'px';
	state.sizeMenuOpen.set(true);
}

function setImmediate(nextImmediate) {
	if (state.immediate.get() === nextImmediate) { return; }
	batch(() => {
		state.immediate.set(nextImmediate);
		if (nextImmediate && state.placed.get()) {
			state.placed.set(false);
			state.rect.set(null);
		}
		closeSizeMenu();
	});
	postToMain({ type: 'mode-changed', mode: nextImmediate ? 'quick' : 'frame' });
}

window.__reset = () => {
	__msgQueue.length = 0;
	if (__msgResolve) { const r = __msgResolve; __msgResolve = null; r(null); }
	lastSentIgnore = false;
	lastSentPlaced = false;
	lastSentDragging = false;
	lastSentShapeKey = '';
	sizeMenu.style.display = 'none';
	bgCtx.clearRect(0, 0, bgCanvas.width, bgCanvas.height);
	uiCtx.clearRect(0, 0, uiCanvas.width, uiCanvas.height);
	batch(() => {
		state.rect.set(null);
		state.placed.set(false);
		state.interaction.set(null);
		state.hoveredWindow.set(null);
		state.bgImageLoaded.set(false);
		state.lockedAspect.set(null);
		state.sizeMenuOpen.set(false);
		state.hudPosition.set('top');
	});
};

window.__triggerScreenshot = () => {
	const r = state.rect.get();
	if (state.placed.get() && r && r.width >= 2 && r.height >= 2) {
		postToMain({ type: 'capture', rect: r, frozen: isFrozen.get() });
	}
};

window.__triggerRecord = () => {
	const r = state.rect.get();
	if (state.placed.get() && r && r.width >= 2 && r.height >= 2) {
		postToMain({ type: 'record', rect: r });
	}
};

window.__init = async (payload) => {
	window.__reset();
	hudStack.style.display = payload.showHud ? 'flex' : 'none';
	batch(() => {
		state.cfg.set(payload);
		state.immediate.set(payload.initialMode === 'quick');
		state.immediateAction.set(payload.initialImmediateAction === 'video' ? 'video' : 'screenshot');
		state.windowRects.set(Array.isArray(payload.windowRects) ? payload.windowRects : []);
	});
	if (payload.snapshotDataUrl) {
		await loadSnapshotImage(payload.snapshotDataUrl);
	}
};

window.__setWindowRects = (rects) => {
	batch(() => {
		state.windowRects.set(Array.isArray(rects) ? rects : []);
		const cur = state.cursor.get();
		if (!state.placed.get() && !state.interaction.get() && cur.x >= 0 && cur.y >= 0) {
			state.hoveredWindow.set(findWindowAtPoint(cur.x, cur.y));
		}
	});
};

window.__clearSelection = () => {
	batch(() => {
		state.rect.set(null);
		state.placed.set(false);
		state.interaction.set(null);
		state.hoveredWindow.set(null);
	});
};

window.__syncMode = (nextMode) => {
	const nextImm = nextMode === 'quick';
	batch(() => {
		state.immediate.set(nextImm);
		if (nextImm && state.placed.get()) {
			state.placed.set(false);
			state.rect.set(null);
		}
		closeSizeMenu();
	});
};

window.__syncImmediateAction = (action) => {
	state.immediateAction.set(action === 'video' ? 'video' : 'screenshot');
};

window.__updateSnapshot = async (dataUrl) => {
	await loadSnapshotImage(dataUrl);
};

// --- Event Listeners ---
hudControls.addEventListener('mousedown', e => e.stopPropagation());
actionBar.addEventListener('mousedown', e => e.stopPropagation());

chkImmediate.addEventListener('change', () => {
	chkImmediate.blur();
	setImmediate(chkImmediate.checked);
});
immediateActionSelect.addEventListener('change', () => {
	immediateActionSelect.blur();
	const act = immediateActionSelect.value === 'video' ? 'video' : 'screenshot';
	state.immediateAction.set(act);
	postToMain({ type: 'immediate-action-changed', immediateAction: act });
});
btnScreenshot.addEventListener('click', e => {
	e.stopPropagation();
	const r = state.rect.get();
	if (r && r.width >= 2 && r.height >= 2) { postToMain({ type: 'capture', rect: r, frozen: isFrozen.get() }); }
});
btnRecord.addEventListener('click', e => {
	e.stopPropagation();
	const r = state.rect.get();
	if (r && r.width >= 2 && r.height >= 2) { postToMain({ type: 'record', rect: r }); }
});
btnCancel.addEventListener('click', e => {
	e.stopPropagation();
	postToMain({ type: 'cancel' });
});

sizeMenuBtn.addEventListener('mousedown', e => e.stopPropagation());
sizeMenuBtn.addEventListener('click', e => {
	e.stopPropagation();
	sizeMenuBtn.blur();
	if (state.sizeMenuOpen.get()) { closeSizeMenu(); } else { openSizeMenu(); }
});
sizeMenu.addEventListener('mousedown', e => e.stopPropagation());
sizeMenu.addEventListener('click', e => {
	e.stopPropagation();
	const btn = e.target.closest('.size-menu-item');
	if (!btn) { return; }
	const ratioAttr = btn.getAttribute('data-ratio');
	if (ratioAttr) {
		batch(() => {
			if (ratioAttr === 'free') {
				state.lockedAspect.set(null);
			} else {
				const parts = ratioAttr.split(':').map(Number);
				const ratio = parts[0] / parts[1];
				state.lockedAspect.set({ ratio, label: ratioAttr });
				const r = state.rect.get();
				if (r && r.width >= 4 && r.height >= 4) {
					const cx = r.x + r.width / 2, cy = r.y + r.height / 2;
					let w = r.width, h = Math.round(w / ratio);
					if (h > window.innerHeight) { h = window.innerHeight; w = Math.round(h * ratio); }
					if (w > window.innerWidth) { w = window.innerWidth; h = Math.round(w / ratio); }
					state.rect.set({
						x: clamp(Math.round(cx - w / 2), 0, Math.max(0, window.innerWidth - w)),
						y: clamp(Math.round(cy - h / 2), 0, Math.max(0, window.innerHeight - h)),
						width: Math.max(4, w), height: Math.max(4, h),
					});
				}
			}
			for (const el of sizeMenu.querySelectorAll('.size-menu-item[data-ratio]')) {
				el.classList.toggle('active', el.getAttribute('data-ratio') === ratioAttr);
			}
			closeSizeMenu();
		});
		return;
	}
	const sizeAttr = btn.getAttribute('data-size');
	if (sizeAttr) {
		const [sw, sh] = sizeAttr.split('x').map(Number);
		if (sw > 0 && sh > 0) {
			const targetW = Math.min(sw, Math.max(16, window.innerWidth));
			const targetH = Math.min(sh, Math.max(16, window.innerHeight));
			const r = state.rect.get();
			const cx = r ? (r.x + r.width / 2) : (window.innerWidth / 2);
			const cy = r ? (r.y + r.height / 2) : (window.innerHeight / 2);
			batch(() => {
				state.rect.set({
					x: clamp(Math.round(cx - targetW / 2), 0, Math.max(0, window.innerWidth - targetW)),
					y: clamp(Math.round(cy - targetH / 2), 0, Math.max(0, window.innerHeight - targetH)),
					width: targetW, height: targetH,
				});
				state.placed.set(true);
				state.lockedAspect.set(null);
				for (const el of sizeMenu.querySelectorAll('.size-menu-item[data-ratio]')) {
					el.classList.toggle('active', el.getAttribute('data-ratio') === 'free');
				}
				closeSizeMenu();
			});
		}
	}
});

dimBadge.addEventListener('mousedown', e => {
	const r = state.rect.get();
	if (e.button !== 0 || !isLivePlaced.get() || !r) { return; }
	e.stopPropagation();
	state.interaction.set({ type: 'move', startX: e.clientX, startY: e.clientY, origRect: { ...r }, lastX: e.clientX, lastY: e.clientY });
});

uiCanvas.addEventListener('mousedown', e => {
	if (state.sizeMenuOpen.get()) { closeSizeMenu(); return; }
	if (e.button === 2) {
		postToMain({ type: 'cancel' });
		return;
	}
	if (e.button !== 0) { return; }
	const x = e.clientX, y = e.clientY;
	dragAbortedByEsc = false;

	const r = state.rect.get();
	if (state.placed.get() && r) {
		const handle = hitTestHandle(x, y, r);
		if (handle) {
			state.interaction.set({ type: 'resize', handle: handle.id, startX: x, startY: y, origRect: { ...r }, lastX: x, lastY: y });
			return;
		}
		if (hitTestBorder(x, y, r)) {
			state.interaction.set({ type: 'move', startX: x, startY: y, origRect: { ...r }, lastX: x, lastY: y });
			return;
		}
	}

	const clickWindow = !state.placed.get() ? (state.hoveredWindow.get() || findWindowAtPoint(x, y)) : null;
	batch(() => {
		state.cursor.set({ x, y });
		state.placed.set(false);
		state.rect.set({ x, y, width: 0, height: 0 });
		state.interaction.set({ type: 'draw', startX: x, startY: y, origRect: { x, y, width: 0, height: 0 }, lastX: x, lastY: y, clickWindow });
	});
	postToMain({ type: 'selection-started' });
});

window.addEventListener('mousemove', e => {
	const x = clamp(e.clientX, 0, window.innerWidth);
	const y = clamp(e.clientY, 0, window.innerHeight);
	ctrlDown = e.ctrlKey;
	altDown = e.altKey;

	const inter = state.interaction.get();
	if (!inter) {
		batch(() => {
			state.cursor.set({ x, y });
			const r = state.rect.get();
			if (state.placed.get() && r) {
				const h = hitTestHandle(x, y, r);
				uiCanvas.style.cursor = h ? h.cursor : hitTestBorder(x, y, r) ? 'move' : 'default';
				state.hoveredWindow.set(null);
			} else {
				uiCanvas.style.cursor = 'crosshair';
				const overHud = hudStack.style.display !== 'none' && isPointOverElement(x, y, hudControls, 2);
				state.hoveredWindow.set(overHud ? null : findWindowAtPoint(x, y));
			}
		});
		return;
	}

	const dx = x - inter.lastX, dy = y - inter.lastY;
	inter.lastX = x; inter.lastY = y;
	let nextRect = state.rect.get();

	if (inter.type === 'draw') {
		if (ctrlDown && nextRect) {
			const nx = clamp(nextRect.x + dx, 0, window.innerWidth - nextRect.width);
			const ny = clamp(nextRect.y + dy, 0, window.innerHeight - nextRect.height);
			inter.startX += nx - nextRect.x;
			inter.startY += ny - nextRect.y;
			nextRect = { x: nx, y: ny, width: nextRect.width, height: nextRect.height };
		} else if (altDown) {
			const hw = Math.abs(x - inter.startX), hh = Math.abs(y - inter.startY);
			nextRect = normalizeRect(clamp(inter.startX - hw, 0, window.innerWidth), clamp(inter.startY - hh, 0, window.innerHeight), clamp(inter.startX + hw, 0, window.innerWidth), clamp(inter.startY + hh, 0, window.innerHeight));
		} else {
			nextRect = normalizeRect(inter.startX, inter.startY, x, y);
		}
	} else if (inter.type === 'move') {
		const o = inter.origRect;
		nextRect = {
			x: clamp(o.x + (x - inter.startX), 0, window.innerWidth - o.width),
			y: clamp(o.y + (y - inter.startY), 0, window.innerHeight - o.height),
			width: o.width, height: o.height,
		};
	} else if (inter.type === 'resize') {
		const o = inter.origRect;
		let left = o.x, top = o.y, right = o.x + o.width, bottom = o.y + o.height;
		const h = inter.handle;
		if (h.includes('w')) { left = clamp(x, 0, right - 4); }
		if (h.includes('e')) { right = clamp(x, left + 4, window.innerWidth); }
		if (h.includes('n')) { top = clamp(y, 0, bottom - 4); }
		if (h.includes('s')) { bottom = clamp(y, top + 4, window.innerHeight); }
		const locked = state.lockedAspect.get();
		if (locked) {
			let w = right - left, ht = bottom - top;
			if (h === 'n' || h === 's') {
				w = Math.round(ht * locked.ratio);
				const cx = o.x + o.width / 2;
				left = clamp(Math.round(cx - w / 2), 0, Math.max(0, window.innerWidth - w));
				right = Math.min(window.innerWidth, left + w);
			} else {
				ht = Math.round(w / locked.ratio);
				if (h.includes('n')) { top = Math.max(0, bottom - ht); ht = bottom - top; }
				else { bottom = Math.min(window.innerHeight, top + ht); ht = bottom - top; }
				w = Math.round(ht * locked.ratio);
				if (h.includes('w')) { left = right - w; } else { right = left + w; }
			}
		}
		nextRect = { x: left, y: top, width: Math.max(4, right - left), height: Math.max(4, bottom - top) };
	}

	batch(() => {
		state.cursor.set({ x, y });
		state.rect.set(nextRect);
	});
});

function triggerImmediate(r) {
	if (state.immediateAction.get() === 'video') {
		postToMain({ type: 'record', rect: r });
	} else {
		postToMain({ type: 'capture', rect: r, frozen: isFrozen.get() });
	}
}

window.addEventListener('mouseup', () => {
	if (dragAbortedByEsc) { dragAbortedByEsc = false; return; }
	const prev = state.interaction.get();
	if (!prev) { return; }
	const wasDraw = prev.type === 'draw';
	const r = state.rect.get();

	if (wasDraw && (!r || (r.width < 4 && r.height < 4)) && prev.clickWindow) {
		const w = prev.clickWindow;
		const winRect = { x: w.x, y: w.y, width: w.width, height: w.height };
		if (state.immediate.get()) {
			state.interaction.set(null);
			triggerImmediate(winRect);
			return;
		}
		batch(() => {
			state.interaction.set(null);
			state.rect.set(winRect);
			state.placed.set(true);
			state.hoveredWindow.set(null);
		});
		return;
	}

	if (!r || r.width < 4 || r.height < 4) {
		batch(() => {
			state.interaction.set(null);
			state.rect.set(null);
			state.placed.set(false);
			const cur = state.cursor.get();
			state.hoveredWindow.set(findWindowAtPoint(cur.x, cur.y));
		});
		return;
	}

	if (wasDraw && state.immediate.get()) {
		state.interaction.set(null);
		triggerImmediate(r);
		return;
	}

	batch(() => {
		state.interaction.set(null);
		state.placed.set(true);
		state.hoveredWindow.set(null);
	});
});

window.addEventListener('contextmenu', e => e.preventDefault());

window.addEventListener('keydown', e => {
	if ((e.ctrlKey || e.metaKey) && (e.key === 'i' || e.key === 'I')) {
		e.preventDefault(); e.stopPropagation();
		if (!e.repeat && !state.placed.get() && !state.interaction.get()) {
			setImmediate(!state.immediate.get());
		}
		return;
	}
	if (e.key === 'Control') { ctrlDown = true; }
	if (e.key === 'Alt') { altDown = true; }
	if (e.key === 'Escape') {
		if (!state.placed.get() || state.interaction.get() || state.immediate.get()) {
			e.preventDefault();
			dragAbortedByEsc = true;
			state.interaction.set(null);
			closeSizeMenu();
			postToMain({ type: 'cancel' });
		}
		return;
	}
	const r = state.rect.get();
	if (state.placed.get() && r) {
		if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) {
			e.preventDefault();
			postToMain({ type: 'capture', rect: r, frozen: isFrozen.get() });
			return;
		}
		if ((e.ctrlKey || e.metaKey) && (e.key === 'r' || e.key === 'R')) {
			e.preventDefault();
			postToMain({ type: 'record', rect: r });
			return;
		}
		const step = e.shiftKey ? 10 : 1;
		if (e.key === 'ArrowLeft') { e.preventDefault(); state.rect.set({ ...r, x: clamp(r.x - step, 0, window.innerWidth - r.width) }); }
		if (e.key === 'ArrowRight') { e.preventDefault(); state.rect.set({ ...r, x: clamp(r.x + step, 0, window.innerWidth - r.width) }); }
		if (e.key === 'ArrowUp') { e.preventDefault(); state.rect.set({ ...r, y: clamp(r.y - step, 0, window.innerHeight - r.height) }); }
		if (e.key === 'ArrowDown') { e.preventDefault(); state.rect.set({ ...r, y: clamp(r.y + step, 0, window.innerHeight - r.height) }); }
	}
});

window.addEventListener('keyup', e => {
	if (e.key === 'Control') { ctrlDown = false; }
	if (e.key === 'Alt') { altDown = false; }
});
</script>
</body>
</html>`;

export const RECORDING_OVERLAY_HTML = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<style>
* { box-sizing: border-box; user-select: none; -webkit-user-select: none; }
html, body {
	margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden;
	background: transparent;
	font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
	font-size: 12px; color: #f3f3f3;
}
#frameBorder {
	position: fixed; pointer-events: none;
	border: 2px solid #f14c4c;
	box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.55);
	transition: border-color 120ms;
}
#frameBorder.paused { border-color: #cca700; }

#pill {
	position: fixed;
	display: inline-flex; align-items: center; gap: 6px;
	padding: 4px 8px;
	background: rgba(24, 24, 28, 0.92);
	backdrop-filter: blur(10px);
	border: 1px solid rgba(255, 255, 255, 0.16);
	border-radius: 999px;
	box-shadow: 0 6px 22px rgba(0, 0, 0, 0.5);
	white-space: nowrap;
}
#dot {
	width: 8px; height: 8px; border-radius: 50%;
	background: #f14c4c;
	animation: pulse 1.1s ease-in-out infinite;
}
#dot.paused { background: #cca700; animation: none; }
@keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }
#timer {
	font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
	font-weight: 600; font-variant-numeric: tabular-nums; min-width: 38px;
	margin-right: 2px;
}
.pill-btn {
	border: 1px solid rgba(255, 255, 255, 0.14);
	background: rgba(255, 255, 255, 0.1);
	color: #f3f3f3; border-radius: 999px;
	width: 26px; height: 24px; padding: 0;
	display: inline-flex; align-items: center; justify-content: center;
	cursor: pointer;
}
.pill-btn:hover { background: rgba(255, 255, 255, 0.22); }
.pill-btn.stop { background: #c53030; border-color: #e53e3e; color: #ffffff; }
.pill-btn.stop:hover { background: #dc3838; }
</style>
</head>
<body>
<div id="frameBorder"></div>
<div id="pill">
	<span id="dot"></span>
	<span id="timer">00:00</span>
	<button class="pill-btn stop" id="btnStop" title="Stop recording">${CODICON_STOP}</button>
	<button class="pill-btn" id="btnPause" title="Pause recording">${CODICON_PAUSE}</button>
	<button class="pill-btn" id="btnCancel" title="Cancel recording">${CODICON_CLOSE}</button>
</div>
<script>
'use strict';
const __msgQueue = [];
let __msgResolve = null;
function postToMain(msg) {
	if (__msgResolve) { const r = __msgResolve; __msgResolve = null; r(msg); }
	else { __msgQueue.push(msg); }
}
window.__nextMessage = () => __msgQueue.length ? Promise.resolve(__msgQueue.shift()) : new Promise(r => { __msgResolve = r; });

const ICON_PAUSE = ${JSON.stringify(CODICON_PAUSE)};
const ICON_CONTINUE = ${JSON.stringify(CODICON_CONTINUE)};

const frameBorder = document.getElementById('frameBorder');
const pill = document.getElementById('pill');
const dot = document.getElementById('dot');
const timerEl = document.getElementById('timer');
const btnStop = document.getElementById('btnStop');
const btnPause = document.getElementById('btnPause');
const btnCancel = document.getElementById('btnCancel');

let paused = false;
let currentlyIgnoring = true;

function clamp(v, min, max) { return Math.max(min, Math.min(max, v)); }
function formatTime(ms) {
	const totalSec = Math.max(0, Math.floor(ms / 1000));
	return String(Math.floor(totalSec / 60)).padStart(2, '0') + ':' + String(totalSec % 60).padStart(2, '0');
}
function setIgnore(ignore) {
	if (ignore !== currentlyIgnoring) {
		currentlyIgnoring = ignore;
		postToMain({ type: 'set-ignore-mouse', ignore });
	}
}

window.__init = ({ displayWidth, displayHeight, rect }) => {
	const borderWidth = 2;
	frameBorder.style.left = (rect.x - borderWidth) + 'px';
	frameBorder.style.top = (rect.y - borderWidth) + 'px';
	frameBorder.style.width = (rect.width + borderWidth * 2) + 'px';
	frameBorder.style.height = (rect.height + borderWidth * 2) + 'px';

	const pRect = pill.getBoundingClientRect();
	const margin = 10;
	const left = clamp(rect.x + rect.width / 2 - pRect.width / 2, 12, displayWidth - pRect.width - 12);
	let top = rect.y + rect.height + borderWidth + margin;
	if (top + pRect.height + 12 > displayHeight) { top = rect.y - borderWidth - pRect.height - margin; }
	if (top < 12) { top = 12; }
	pill.style.left = Math.round(left) + 'px';
	pill.style.top = Math.round(top) + 'px';
};

window.__update = ({ elapsedMs, paused: isPaused }) => {
	paused = !!isPaused;
	timerEl.textContent = formatTime(elapsedMs);
	dot.classList.toggle('paused', paused);
	frameBorder.classList.toggle('paused', paused);
	btnPause.innerHTML = paused ? ICON_CONTINUE : ICON_PAUSE;
	btnPause.title = paused ? 'Resume recording' : 'Pause recording';
};

window.addEventListener('mousemove', e => {
	const r = pill.getBoundingClientRect();
	const pad = 4;
	const overPill = e.clientX >= r.left - pad && e.clientX <= r.right + pad && e.clientY >= r.top - pad && e.clientY <= r.bottom + pad;
	setIgnore(!overPill);
});
pill.addEventListener('mouseleave', () => setIgnore(true));

btnStop.addEventListener('click', () => postToMain({ type: 'control', action: 'stop' }));
btnPause.addEventListener('click', () => postToMain({ type: 'control', action: paused ? 'resume' : 'pause' }));
btnCancel.addEventListener('click', () => postToMain({ type: 'control', action: 'cancel' }));
</script>
</body>
</html>`;
