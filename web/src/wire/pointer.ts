// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
// Viewer input capture for Wire remote control (wire-viewer.tsx): while the
// host has granted control, maps the viewer's keyboard, mouse and pointer
// events on the video to the session's sendKey/sendPointer/sendMove/
// sendButton/sendWheel calls. The input devices come from the viewer snapshot:
// - tablet (a program has the guest's absolute tablet open): pointer moves,
//   buttons and wheel go to the guest with positions normalized to 0..1 inside
//   the displayed video picture (object-contain letterboxing excluded).
// - mouse without tablet (relative mouse): clicking the video takes pointer
//   lock; motion then sends movementX/Y scaled to guest pixels, and buttons
//   and wheel go to the guest.
// - neither: keyboard only.
// Cleanup, window blur and pointer lock loss release held keys and buttons;
// cleanup also exits pointer lock.
export interface ViewerKeyModifiers {
	key?: string;
	ctrl?: boolean;
	alt?: boolean;
	shift?: boolean;
	meta?: boolean;
	repeat?: boolean;
}

export interface ViewerInputSink {
	sendKey(code: string, down: boolean, mods?: ViewerKeyModifiers): void;
	sendPointer(x: number, y: number): void;
	sendMove(dx: number, dy: number): void;
	sendButton(button: number, down: boolean): void;
	sendWheel(delta: number): void;
}

export interface ViewerInputOptions {
	video: HTMLVideoElement;
	sink: ViewerInputSink;
	/** The guest has the absolute tablet open (takes precedence over mouse). */
	tablet: boolean;
	/** The guest has the relative mouse open (and not the tablet). */
	mouse: boolean;
	/** Called when pointer lock is gained or lost. */
	onLockChange?: (locked: boolean) => void;
}

interface Rect { left: number; top: number; width: number; height: number }

const clamp01 = (n: number): number => (n < 0 ? 0 : n > 1 ? 1 : n);

/** The video picture's rectangle in viewport coordinates (object-contain). */
export function videoContentRect(video: HTMLVideoElement): Rect {
	const r = video.getBoundingClientRect();
	const vw = video.videoWidth, vh = video.videoHeight;
	if (!vw || !vh || !r.width || !r.height) return { left: r.left, top: r.top, width: r.width, height: r.height };
	const scale = Math.min(r.width / vw, r.height / vh);
	const width = vw * scale, height = vh * scale;
	return { left: r.left + (r.width - width) / 2, top: r.top + (r.height - height) / 2, width, height };
}

function isEditable(target: EventTarget | null): boolean {
	const el = target instanceof Element ? target : null;
	if (!el) return false;
	if (el.closest("input, textarea, select, button, a[href]")) return true;
	return (el as HTMLElement).isContentEditable === true;
}

/** Capture viewer input for a granted control session; returns the detach function. */
export function attachViewerInput(opts: ViewerInputOptions): () => void {
	const { video, sink, tablet, mouse } = opts;
	const notifyLock = opts.onLockChange;
	const keys = new Set<string>();
	const buttons = new Set<number>();
	let detached = false;

	const locked = (): boolean => document.pointerLockElement === video;

	const setButton = (button: number, down: boolean): void => {
		if (down === buttons.has(button)) return;
		if (down) buttons.add(button);
		else buttons.delete(button);
		sink.sendButton(button, down);
	};
	// DOM MouseEvent.button: 0 left, 1 middle, 2 right; e.buttons bits: 1 left, 4 middle, 2 right.
	const BUTTON_BITS: ReadonlyArray<readonly [number, number]> = [[0, 1], [1, 4], [2, 2]];
	const syncButtons = (e: { buttons: number }): void => {
		for (const [button, bit] of BUTTON_BITS) setButton(button, (e.buttons & bit) !== 0);
	};
	const releaseKeys = (): void => {
		for (const code of keys) sink.sendKey(code, false);
		keys.clear();
	};
	const releaseButtons = (): void => {
		for (const button of [...buttons]) setButton(button, false);
	};
	const releaseAll = (): void => {
		releaseKeys();
		releaseButtons();
	};

	// ---- keyboard (window capture, so focused page controls do not swallow it) ----
	const keyMods = (e: KeyboardEvent): ViewerKeyModifiers => ({
		key: e.key, ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey, meta: e.metaKey, repeat: e.repeat,
	});
	const onKeyDown = (e: KeyboardEvent): void => {
		if (!e.code || e.isComposing || isEditable(e.target)) return;
		if (keys.has(e.code)) {
			// A held key repeats: the terminal fallback needs it, evdev ignores repeats.
			sink.sendKey(e.code, true, keyMods(e));
			e.preventDefault();
			return;
		}
		keys.add(e.code);
		sink.sendKey(e.code, true, keyMods(e));
		e.preventDefault();
	};
	const onKeyUp = (e: KeyboardEvent): void => {
		if (!e.code || e.isComposing || !keys.has(e.code)) return;
		keys.delete(e.code);
		sink.sendKey(e.code, false, keyMods(e));
		e.preventDefault();
	};

	// ---- absolute pointer (tablet) ----
	const sendPosition = (e: MouseEvent): void => {
		const r = videoContentRect(video);
		sink.sendPointer(
			clamp01((e.clientX - r.left) / Math.max(1, r.width)),
			clamp01((e.clientY - r.top) / Math.max(1, r.height)),
		);
	};
	const onPointerDown = (e: PointerEvent): void => {
		if (!tablet) return;
		e.preventDefault();
		video.focus({ preventScroll: true });
		try { video.setPointerCapture(e.pointerId); } catch { /* pointer is gone */ }
		sendPosition(e);
		syncButtons(e);
	};
	const onPointerMove = (e: PointerEvent): void => {
		if (!tablet) return;
		sendPosition(e);
		syncButtons(e);
	};
	const onPointerUp = (e: PointerEvent): void => {
		if (!tablet) return;
		syncButtons(e);
	};
	const onPointerGone = (): void => {
		if (tablet) releaseButtons();
	};

	// ---- relative pointer (mouse with pointer lock) ----
	const onVideoClick = (): void => {
		if (tablet || !mouse || locked()) return;
		try {
			const p = video.requestPointerLock?.() as unknown;
			if (p && typeof (p as Promise<void>).catch === "function") (p as Promise<void>).catch(() => {});
		} catch { /* pointer lock is unavailable or refused */ }
	};
	const onMouseMove = (e: MouseEvent): void => {
		if (tablet || !locked()) return;
		if (!e.movementX && !e.movementY) return;
		const r = videoContentRect(video);
		const scale = video.videoWidth > 0 && r.width > 0 ? video.videoWidth / r.width : 1;
		sink.sendMove(e.movementX * scale, e.movementY * scale);
	};
	const onMouseDown = (e: MouseEvent): void => {
		if (tablet || !locked() || !BUTTON_BITS.some(([button]) => button === e.button)) return;
		e.preventDefault();
		setButton(e.button, true);
	};
	const onMouseUp = (e: MouseEvent): void => {
		if (tablet || !locked() || !buttons.has(e.button)) return;
		e.preventDefault();
		setButton(e.button, false);
	};
	const onLockChange = (): void => {
		if (!locked()) releaseButtons();
		notifyLock?.(locked());
	};

	// ---- shared: wheel, context menu, blur ----
	const onWheel = (e: WheelEvent): void => {
		if (!tablet && !locked()) return;
		e.preventDefault();
		if (e.deltaY) sink.sendWheel(e.deltaY < 0 ? 1 : -1);
	};
	const onContextMenu = (e: MouseEvent): void => {
		if (tablet || locked()) e.preventDefault();
	};
	const onBlur = (): void => { releaseAll(); };
	const onVisibility = (): void => { if (document.hidden) releaseAll(); };

	window.addEventListener("keydown", onKeyDown, true);
	window.addEventListener("keyup", onKeyUp, true);
	window.addEventListener("blur", onBlur);
	document.addEventListener("visibilitychange", onVisibility);
	document.addEventListener("mousemove", onMouseMove);
	document.addEventListener("mousedown", onMouseDown);
	document.addEventListener("mouseup", onMouseUp);
	document.addEventListener("pointerlockchange", onLockChange);
	video.addEventListener("pointerdown", onPointerDown);
	video.addEventListener("pointermove", onPointerMove);
	video.addEventListener("pointerup", onPointerUp);
	video.addEventListener("pointercancel", onPointerGone);
	video.addEventListener("lostpointercapture", onPointerGone);
	video.addEventListener("click", onVideoClick);
	video.addEventListener("wheel", onWheel, { passive: false });
	video.addEventListener("contextmenu", onContextMenu);
	notifyLock?.(locked());

	return () => {
		if (detached) return;
		detached = true;
		window.removeEventListener("keydown", onKeyDown, true);
		window.removeEventListener("keyup", onKeyUp, true);
		window.removeEventListener("blur", onBlur);
		document.removeEventListener("visibilitychange", onVisibility);
		document.removeEventListener("mousemove", onMouseMove);
		document.removeEventListener("mousedown", onMouseDown);
		document.removeEventListener("mouseup", onMouseUp);
		document.removeEventListener("pointerlockchange", onLockChange);
		video.removeEventListener("pointerdown", onPointerDown);
		video.removeEventListener("pointermove", onPointerMove);
		video.removeEventListener("pointerup", onPointerUp);
		video.removeEventListener("pointercancel", onPointerGone);
		video.removeEventListener("lostpointercapture", onPointerGone);
		video.removeEventListener("click", onVideoClick);
		video.removeEventListener("wheel", onWheel);
		video.removeEventListener("contextmenu", onContextMenu);
		releaseAll();
		if (document.pointerLockElement === video) {
			try { document.exitPointerLock?.(); } catch { /* already unlocked */ }
		}
		notifyLock?.(false);
	};
}
