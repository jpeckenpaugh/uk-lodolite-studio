// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
// What Wire shares (host.ts adds it to each viewer's RTCPeerConnection):
// - captureScreen(): getDisplayMedia, the browser's tab/window/screen picker,
//   preferring the current tab (frame rate capped at 30, no audio);
// - captureGuestDisplay(): the guest's /dev/fb0 canvas (#fb, Display.tsx) via
//   canvas.captureStream(30); #fb exists only while a guest program has the
//   display open (its window may be hidden or minimized).
// Video tracks get contentHint "detail" (or "text") so screen text stays
// sharp. stop() ends every track; track ended events (the browser's own
// "Stop sharing") are handled by host.ts.
import type { CaptureMode } from "./types.ts";

/** A captured media stream and its cleanup. */
export interface WireCapture {
	mode: CaptureMode;
	stream: MediaStream;
	stop(): void;
}

function tuneTrack(track: MediaStreamTrack): void {
	try {
		track.contentHint = "detail";
	} catch {
		try { track.contentHint = "text"; } catch { /* contentHint unsupported */ }
	}
}

function makeCapture(mode: CaptureMode, stream: MediaStream): WireCapture {
	for (const track of stream.getVideoTracks()) tuneTrack(track);
	let stopped = false;
	return {
		mode,
		stream,
		stop() {
			if (stopped) return;
			stopped = true;
			for (const track of stream.getTracks()) {
				try { track.stop(); } catch { /* already ended */ }
			}
		},
	};
}

function stopStream(stream: MediaStream): void {
	for (const track of stream.getTracks()) {
		try { track.stop(); } catch { /* already ended */ }
	}
}

/** Capture a screen, window or tab through the browser's picker. */
export async function captureScreen(): Promise<WireCapture> {
	const md = navigator.mediaDevices;
	if (!md || typeof md.getDisplayMedia !== "function") {
		throw new Error("Screen sharing is not available in this browser. Share the guest display instead.");
	}
	let stream: MediaStream;
	try {
		stream = await md.getDisplayMedia({
			video: { frameRate: { ideal: 30, max: 30 } },
			audio: false,
			preferCurrentTab: true,
			selfBrowserSurface: "include",
			surfaceSwitching: "include",
		} as DisplayMediaStreamOptions);
	} catch (e) {
		const err = e as DOMException | undefined;
		if (err?.name === "NotAllowedError" || err?.name === "AbortError") throw new Error("Screen sharing was cancelled.");
		if (err?.name === "NotFoundError") throw new Error("No screen, window or tab is available to share.");
		if (err?.name === "NotReadableError") throw new Error("The screen could not be captured. It may be blocked by the system or another app.");
		throw new Error(err?.message ? `Screen sharing failed: ${err.message}` : "Screen sharing failed.");
	}
	if (!stream.getVideoTracks().length) {
		stopStream(stream);
		throw new Error("No video was captured. Pick a screen, window or tab to share.");
	}
	return makeCapture("screen", stream);
}

/** Capture the guest's display canvas (#fb, /dev/fb0) at 30 fps. */
export function captureGuestDisplay(): WireCapture {
	const canvas = document.getElementById("fb");
	if (!(canvas instanceof HTMLCanvasElement) || canvas.width <= 0 || canvas.height <= 0) {
		throw new Error("No guest display is open. Start a program that uses the display, or share the screen or tab instead.");
	}
	if (typeof canvas.captureStream !== "function") {
		throw new Error("This browser cannot capture the guest display. Share the screen or tab instead.");
	}
	let stream: MediaStream;
	try {
		stream = canvas.captureStream(30);
	} catch (e) {
		throw new Error(`Could not capture the guest display: ${(e as Error).message}`);
	}
	if (!stream.getVideoTracks().length) {
		stopStream(stream);
		throw new Error("No guest display frames are available. Start a program that uses the display, or share the screen or tab instead.");
	}
	return makeCapture("display", stream);
}
