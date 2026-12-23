// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
// Auto host sharing for an instance launched with ?wirehost=1: polls for the
// guest display canvas (#fb; captureGuestDisplay() throws until it exists
// with frames) and starts a Wire host session on it. When the session stops
// (capture ended, stop, error), it clears the session, notifies subscribers
// and resumes polling so a display that comes back is shared again.
//
// Each snapshot change is posted to the parent frame when embedded
// (`window.parent.postMessage({ type: "kw-wire", host: snapshot }, "*")`).
// The host dashboard (?host=, host.tsx) talks back over postMessage:
//   { type: "kw-wire-cmd", cmd: "approveControl"|"denyControl"|"revokeControl", viewerId?: string }
//   { type: "kw-wire-ping" } -> replies { type: "kw-wire", host: snapshot() }
// Shapes are validated; commands from any source other than the parent are
// ignored. Leaving the page (pagehide) stops the session.
import { captureGuestDisplay, type WireCapture } from "./capture.ts";
import { startHostSession, type HostSession, type HostSnapshot } from "./host.ts";

/** The auto host's API on KW.wire (?wirehost=1). */
export interface WireHostApi {
	/** The live session's snapshot, or null while no display is shared. */
	snapshot(): HostSnapshot | null;
	/** Called on every snapshot change (including the session starting or stopping). */
	subscribe(fn: () => void): () => void;
	approveControl(viewerId?: string): void;
	denyControl(viewerId?: string): void;
	/** Revoke one viewer's control, or every controller when viewerId is omitted. */
	revokeControl(viewerId?: string): void;
	/** Stop the current session (polling continues; the display is shared again if it comes back). */
	stop(): void;
}

/** How often to look for the guest display while it is not available. */
const POLL_MS = 300;

type Cmd = "approveControl" | "denyControl" | "revokeControl";
const CMDS: readonly string[] = ["approveControl", "denyControl", "revokeControl"];

export function startAutoHost(): WireHostApi {
	const listeners = new Set<() => void>();
	let session: HostSession | null = null;
	let unsubscribeSession: (() => void) | null = null;
	let poll: ReturnType<typeof setInterval> | null = null;
	let disposed = false;

	const snapshot = (): HostSnapshot | null => (session ? session.snapshot() : null);

	const postHost = (): void => {
		if (window.parent === window) return;
		try {
			window.parent.postMessage({ type: "kw-wire", host: snapshot() }, "*");
		} catch { /* parent gone */ }
	};

	const notify = (): void => {
		for (const fn of [...listeners]) {
			try { fn(); } catch (e) { console.error("[wire] auto host listener failed", e); }
		}
	};

	const changed = (): void => {
		postHost();
		notify();
	};

	const stopPolling = (): void => {
		if (poll === null) return;
		clearInterval(poll);
		poll = null;
	};

	const endSession = (s: HostSession): void => {
		if (session !== s) return;
		session = null;
		const unsub = unsubscribeSession;
		unsubscribeSession = null;
		try { unsub?.(); } catch { /* ignore */ }
		changed();
		schedulePoll();
	};

	function schedulePoll(): void {
		if (disposed || poll !== null || session !== null) return;
		poll = setInterval(tryStart, POLL_MS);
	}

	function tryStart(): void {
		if (disposed || session !== null) return;
		let capture: WireCapture;
		try {
			capture = captureGuestDisplay();
		} catch {
			return; // no display yet (or no frames): try again on the next poll
		}
		let s: HostSession | null = null;
		try {
			s = startHostSession({
				capture,
				onStop: () => {
					if (s) endSession(s);
				},
			});
		} catch (e) {
			try { capture.stop(); } catch { /* ignore */ }
			console.warn("[wire] auto host could not start", e);
			return;
		}
		stopPolling();
		session = s;
		unsubscribeSession = s.subscribe(() => {
			if (session === s) changed();
		});
		changed();
	}

	function onMessage(ev: MessageEvent): void {
		if (window.parent !== window && ev.source !== window.parent) return;
		const d: unknown = ev.data;
		if (!d || typeof d !== "object") return;
		const m = d as { type?: unknown; cmd?: unknown; viewerId?: unknown };
		if (m.type === "kw-wire-cmd") {
			if (typeof m.cmd !== "string" || !CMDS.includes(m.cmd)) return;
			if (m.viewerId !== undefined && typeof m.viewerId !== "string") return;
			const viewerId = m.viewerId;
			const s = session;
			if (!s) return;
			const cmd = m.cmd as Cmd;
			if (cmd === "approveControl") s.approveControl(viewerId);
			else if (cmd === "denyControl") s.denyControl(viewerId);
			else s.revokeControl(viewerId);
		} else if (m.type === "kw-wire-ping") {
			postHost();
		}
	}

	addEventListener("message", onMessage);
	addEventListener("pagehide", () => {
		disposed = true;
		stopPolling();
		const s = session;
		if (s) s.stop("Page closed.");
	});

	schedulePoll();

	return {
		snapshot,
		subscribe(fn) {
			listeners.add(fn);
			return () => { listeners.delete(fn); };
		},
		approveControl(viewerId) { session?.approveControl(viewerId); },
		denyControl(viewerId) { session?.denyControl(viewerId); },
		revokeControl(viewerId) { session?.revokeControl(viewerId); },
		stop() { session?.stop("Sharing stopped."); },
	};
}
