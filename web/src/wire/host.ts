// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
// Wire's host session: one RTCPeerConnection per viewer, fed by the captured
// stream (capture.ts), signaled over a room relay (signal.ts).
//
// The host creates a random 12-character room id; its share link is
// `${location.origin}/?wire=${room}`. A viewer broadcasts `hello`; the host
// answers with a targeted `offer`, the viewer with an `answer`, and both
// trickle `ice` candidates (buffered until the remote description is set).
// Each viewer's peer connection also carries an ordered, reliable
// "wire-control" DataChannel for shared remote control: viewers request
// control, the host approves or denies pending requests, and any number of
// approved viewers can control alongside the host at the same time (no turn
// passing). While granted, each controller's JSON input messages are injected
// into the guest's evdev (display.ts/evdev()); local host display input stays
// enabled (the wire/control.ts gate stays false), and keys/buttons are
// released when the last controller is removed or the session stops. The host
// tracks each viewer's connection state, drops it
// on failed, closed or the viewer's `bye`, and on stop sends `bye`, closes
// every peer connection and data channel, stops the capture's tracks and
// closes the signal. If the captured track ends (the browser's "Stop
// sharing"), the session stops itself.
//
// Terminal access is a second ordered, reliable "wire-terminal" DataChannel
// on each peer connection, independent of remote control. A viewer requests a
// guest shell; the host approves or denies one pending request at a time and
// at most one viewer holds the terminal. On approval the host spawns a pty
// with KW.vm.spawn(), streams its raw output as binary messages, and accepts
// JSON input/resize/release messages from the active viewer.
import { RTC_CONFIG, WIRE_CONTROL_CHANNEL, WIRE_TERMINAL_CHANNEL, isIceCandidateInit, isSessionDescription, newRoomId, randomId } from "./types.ts";
import type { HostControlMessage, HostControlState, HostTerminalMessage, HostTerminalState, RemoteInputState, WireMessage, WireSignal } from "./types.ts";
import { createSignal } from "./signal.ts";
import type { WireCapture } from "./capture.ts";
import { evdev } from "../display.ts";
import { KW } from "../kw.ts";
import { BTN_LEFT, BTN_MIDDLE, BTN_RIGHT, domCodeToLinux } from "../sdk.ts";
import type { KernelHandle, Pty } from "../sdk.ts";

export interface HostSnapshot {
	room: string;
	shareUrl: string;
	mode: WireCapture["mode"];
	id: string;
	signalKind: WireSignal["kind"];
	/** Viewers the host knows (joining, connected or reconnecting). */
	viewers: number;
	/** Viewers whose peer connection is connected. */
	connected: number;
	/** Human-readable connection/status message. */
	status: string;
	/** Shared remote-control state: pending viewer requests and current controllers. */
	control: HostControlState;
	/** Terminal-access state: the pending viewer request and active terminal viewer. */
	terminal: HostTerminalState;
}

export interface HostOptions {
	capture: WireCapture;
	/** A room id to reuse (default: a fresh random one). */
	room?: string;
	/** Signal URL override (default: ?wireSignal / __KW_WIRE__ / BroadcastChannel). */
	signalUrl?: string | null;
	/** Called once when the session stops (host Stop, track ended, or error). */
	onStop?: (reason: string) => void;
}

export interface HostSession {
	readonly room: string;
	readonly shareUrl: string;
	readonly id: string;
	snapshot(): HostSnapshot;
	subscribe(fn: () => void): () => void;
	/** Approve a viewer for shared control (pending or connected); with no id, approve all pending. */
	approveControl(viewerId?: string): void;
	/** Deny a pending control request; with no id, deny all pending. */
	denyControl(viewerId?: string): void;
	/** Revoke a controller (or, with no id, all controllers) and release held inputs when none remain. */
	revokeControl(viewerId?: string): void;
	/** Grant the pending terminal request (or the matching connected viewer) a shell. */
	approveTerminal(viewerId?: string): void;
	/** Deny the pending terminal request (or the matching one). */
	denyTerminal(viewerId?: string): void;
	/** Revoke the active terminal viewer's shell. */
	revokeTerminal(reason?: string): void;
	stop(reason?: string): void;
}

interface ViewerEntry {
	pc: RTCPeerConnection;
	channel: RTCDataChannel;
	terminalChannel: RTCDataChannel;
	offerSent: boolean;
	outgoingCandidates: RTCIceCandidateInit[];
	pendingCandidates: RTCIceCandidateInit[];
}

/** How often the host reports evdev's open state to each controller. */
const CONTROL_POLL_MS = 500;
/** Largest relative pointer step accepted from a controller (pixels). */
const MAX_MOVE = 2000;
/** Largest wheel step accepted from a controller (clicks). */
const MAX_WHEEL = 10;
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const emptyInput = (): RemoteInputState => ({ keyboard: false, mouse: false, tablet: false });
const sameInput = (a: RemoteInputState, b: RemoteInputState): boolean =>
	a.keyboard === b.keyboard && a.mouse === b.mouse && a.tablet === b.tablet;

/** Map a viewer key event to terminal input bytes (used when no guest evdev keyboard is open). */
function terminalKeySequence(m: Record<string, unknown>): string | null {
	const key = typeof m.key === "string" ? m.key : "";
	const ctrl = m.ctrl === true, alt = m.alt === true, shift = m.shift === true, meta = m.meta === true;
	if (meta) return null;
	if (ctrl) {
		if (key === " ") return "\x00";
		if (key === "?") return "\x7f";
		if (key.length === 1) {
			const c = key.toUpperCase().charCodeAt(0);
			if (c >= 64 && c <= 95) return String.fromCharCode(c - 64);
		}
	}
	const table: Record<string, string> = {
		Enter: "\r", Backspace: "\x7f", Tab: shift ? "\x1b[Z" : "\t", Escape: "\x1b",
		ArrowUp: "\x1b[A", ArrowDown: "\x1b[B", ArrowRight: "\x1b[C", ArrowLeft: "\x1b[D",
		Home: "\x1b[H", End: "\x1b[F", PageUp: "\x1b[5~", PageDown: "\x1b[6~", Delete: "\x1b[3~", Insert: "\x1b[2~",
		F1: "\x1bOP", F2: "\x1bOQ", F3: "\x1bOR", F4: "\x1bOS", F5: "\x1b[15~", F6: "\x1b[17~", F7: "\x1b[18~",
		F8: "\x1b[19~", F9: "\x1b[20~", F10: "\x1b[21~", F11: "\x1b[23~", F12: "\x1b[24~",
	};
	if (Object.prototype.hasOwnProperty.call(table, key)) return table[key]!;
	if (key.length === 1) return (alt ? "\x1b" : "") + key;
	return null;
}

/** Start sharing `capture` as a host session in a room. */
export function startHostSession(opts: HostOptions): HostSession {
	const { capture } = opts;
	const id = randomId(8);
	const room = opts.room ?? newRoomId();
	const shareUrl = `${location.origin}/?wire=${encodeURIComponent(room)}`;
	let signal: WireSignal;
	try {
		signal = createSignal(room, id, opts.signalUrl);
	} catch (e) {
		try { capture.stop(); } catch { /* ignore */ }
		throw e;
	}
	const signalKind = signal.kind;
	const viewers = new Map<string, ViewerEntry>();
	const listeners = new Set<() => void>();
	let stopped = false;
	let status = signalKind === "broadcast" ? "Waiting for viewers…" : "Starting signaling…";
	let pendingControl: string[] = [];
	let controllers: string[] = [];
	let controlPoll: ReturnType<typeof setInterval> | null = null;
	const lastInputStates = new Map<string, RemoteInputState>();
	let pendingTerminal: string | null = null;
	let terminalViewer: string | null = null;
	let terminalPty: Pty | null = null;
	let terminalReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
	let snap: HostSnapshot = {
		room, shareUrl, mode: capture.mode, id, signalKind, viewers: 0, connected: 0, status,
		control: { pending: [], controllers: [] },
		terminal: { pending: null, active: null },
	};

	const connectedCount = (): number => {
		let n = 0;
		for (const entry of viewers.values()) if (entry.pc.connectionState === "connected") n++;
		return n;
	};
	const emit = (): void => {
		snap = {
			room, shareUrl, mode: capture.mode, id, signalKind, viewers: viewers.size, connected: connectedCount(), status,
			control: { pending: [...pendingControl], controllers: [...controllers] },
			terminal: { pending: pendingTerminal, active: terminalViewer },
		};
		for (const fn of [...listeners]) {
			try { fn(); } catch (e) { console.error("[wire] host listener failed", e); }
		}
	};
	const setStatus = (next: string): void => {
		if (status === next) return;
		status = next;
		emit();
	};
	const send = (msg: WireMessage): void => {
		try { signal.send(msg); } catch { /* closed */ }
	};

	// ---- remote control -----------------------------------------------------
	const readInputState = (): RemoteInputState => {
		const st = evdev()?.state;
		return st ? { keyboard: st.keyboard, mouse: st.mouse, tablet: st.tablet } : emptyInput();
	};
	const sendControl = (entry: ViewerEntry | undefined, msg: HostControlMessage): void => {
		const channel = entry?.channel;
		if (!channel || channel.readyState !== "open") return;
		try { channel.send(JSON.stringify(msg)); } catch (e) { console.warn("[wire] could not send control message", e); }
	};
	function stopControlPolling(): void {
		if (controlPoll !== null) {
			clearInterval(controlPoll);
			controlPoll = null;
		}
	}
	function pushInputState(entry: ViewerEntry, viewerId: string, force = false): void {
		const state = readInputState();
		const last = lastInputStates.get(viewerId);
		if (!force && last && sameInput(last, state)) return;
		lastInputStates.set(viewerId, state);
		sendControl(entry, { type: "input-state", ...state });
	}
	function startControlPolling(): void {
		if (controlPoll !== null || controllers.length === 0) return;
		controlPoll = setInterval(() => {
			if (stopped || controllers.length === 0) {
				stopControlPolling();
				return;
			}
			let changed = false;
			for (const viewerId of [...controllers]) {
				const entry = viewers.get(viewerId);
				if (!entry) {
					removeController(viewerId, undefined, false);
					changed = true;
					continue;
				}
				pushInputState(entry, viewerId);
			}
			if (changed) emit();
		}, CONTROL_POLL_MS);
	}
	/** Remove one controller, releasing inputs if it was the last. Returns whether it changed. */
	function removeController(viewerId: string, reason?: string, notify = false): boolean {
		const idx = controllers.indexOf(viewerId);
		if (idx === -1) return false;
		controllers.splice(idx, 1);
		lastInputStates.delete(viewerId);
		if (notify) {
			const entry = viewers.get(viewerId);
			if (entry) sendControl(entry, reason !== undefined ? { type: "control-revoked", reason } : { type: "control-revoked" });
		}
		if (controllers.length === 0) {
			stopControlPolling();
			lastInputStates.clear();
			try { evdev()?.releaseAll(); } catch { /* ignore */ }
		}
		return true;
	}

	function handleViewerControl(viewerId: string, entry: ViewerEntry, raw: string): void {
		if (stopped) return;
		let data: unknown;
		try { data = JSON.parse(raw); } catch { return; }
		if (!data || typeof data !== "object") return;
		const m = data as Record<string, unknown>;
		if (m.type === "control-request") {
			if (controllers.includes(viewerId)) {
				sendControl(entry, { type: "control-granted" });
				pushInputState(entry, viewerId, true);
				return;
			}
			if (pendingControl.includes(viewerId)) return;
			// One viewer can have several requests in flight; keep pending de-duplicated.
			pendingControl.push(viewerId);
			emit();
			return;
		}
		if (m.type === "control-release") {
			let changed = false;
			if (removeController(viewerId, undefined, false)) changed = true;
			const pi = pendingControl.indexOf(viewerId);
			if (pi !== -1) {
				pendingControl.splice(pi, 1);
				changed = true;
			}
			if (changed) emit();
			return;
		}
		if (!controllers.includes(viewerId)) return;
		if (m.type === "input-key") {
			if (typeof m.code !== "string" || m.code.length === 0 || m.code.length > 64 || typeof m.down !== "boolean") return;
			const ev = evdev();
			if (ev?.keyboardOpen) {
				if (m.repeat === true) return;
				const code = domCodeToLinux(m.code);
				if (code === undefined) return;
				ev.key(code, m.down);
			} else if (m.down) {
				// No guest input device is open (e.g. a terminal-only session):
				// send the key to the page's current terminal instead.
				const seq = terminalKeySequence(m);
				if (!seq) return;
				const list = KW.windows?.list();
				const n = list?.find((t) => t.current)?.n ?? 0;
				if (KW.windows) KW.windows.send(n, seq);
				else KW.term?.send(seq);
			}
		} else if (m.type === "input-pointer") {
			if (typeof m.x !== "number" || !Number.isFinite(m.x) || typeof m.y !== "number" || !Number.isFinite(m.y)) return;
			evdev()?.moveTo(clamp(m.x, 0, 1), clamp(m.y, 0, 1));
		} else if (m.type === "input-move") {
			if (typeof m.dx !== "number" || !Number.isFinite(m.dx) || typeof m.dy !== "number" || !Number.isFinite(m.dy)) return;
			evdev()?.move(clamp(m.dx, -MAX_MOVE, MAX_MOVE), clamp(m.dy, -MAX_MOVE, MAX_MOVE));
		} else if (m.type === "input-button") {
			if (typeof m.button !== "number" || !Number.isInteger(m.button) || m.button < 0 || m.button > 2 || typeof m.down !== "boolean") return;
			const ev = evdev();
			if (!ev) return;
			const btn = m.button === 0 ? BTN_LEFT : m.button === 1 ? BTN_MIDDLE : BTN_RIGHT;
			if (ev.tabletOpen) ev.tabletButton(btn, m.down);
			else ev.button(btn, m.down);
		} else if (m.type === "input-wheel") {
			if (typeof m.delta !== "number" || !Number.isFinite(m.delta)) return;
			const delta = clamp(m.delta, -MAX_WHEEL, MAX_WHEEL);
			const ev = evdev();
			if (!ev) return;
			if (ev.tabletOpen) ev.tabletWheel(delta);
			else ev.wheel(delta);
		}
	}

	const approveControl = (viewerId?: string): void => {
		if (stopped) return;
		const targets = viewerId !== undefined
			? (viewers.has(viewerId) && (pendingControl.includes(viewerId) || !controllers.includes(viewerId)) ? [viewerId] : [])
			: pendingControl.slice();
		const valid = targets.filter((target) => viewers.has(target));
		if (valid.length === 0) return;
		pendingControl = pendingControl.filter((id) => !valid.includes(id));
		for (const target of valid) {
			const entry = viewers.get(target);
			if (!entry) continue;
			if (controllers.includes(target)) {
				sendControl(entry, { type: "control-granted" });
				pushInputState(entry, target, true);
				continue;
			}
			controllers.push(target);
			lastInputStates.delete(target);
			sendControl(entry, { type: "control-granted" });
			pushInputState(entry, target, true);
		}
		if (controllers.length > 0) startControlPolling();
		emit();
	};
	const denyControl = (viewerId?: string): void => {
		if (stopped || pendingControl.length === 0) return;
		const targets = viewerId !== undefined
			? pendingControl.filter((id) => id === viewerId)
			: pendingControl.slice();
		if (targets.length === 0) return;
		pendingControl = pendingControl.filter((id) => !targets.includes(id));
		for (const target of targets) {
			sendControl(viewers.get(target), { type: "control-denied", reason: "Host denied the request" });
		}
		emit();
	};
	const revokeControl = (viewerId?: string): void => {
		if (stopped) return;
		const targets = viewerId !== undefined
			? controllers.filter((id) => id === viewerId)
			: controllers.slice();
		if (targets.length === 0) return;
		let changed = false;
		for (const target of targets) {
			if (removeController(target, undefined, true)) changed = true;
		}
		if (changed) emit();
	};

	// ---- terminal access ----------------------------------------------------
	const sendTerminal = (entry: ViewerEntry | undefined, msg: HostTerminalMessage): void => {
		const channel = entry?.terminalChannel;
		if (!channel || channel.readyState !== "open") return;
		try { channel.send(JSON.stringify(msg)); } catch (e) { console.warn("[wire] could not send terminal message", e); }
	};
	function cancelTerminalReader(): void {
		const reader = terminalReader;
		terminalReader = null;
		if (!reader) return;
		try { void reader.cancel().catch(() => {}); } catch { /* already closed */ }
	}
	function releaseTerminalPty(): void {
		const pty = terminalPty;
		terminalPty = null;
		cancelTerminalReader();
		if (!pty) return;
		try { void pty.close().catch(() => {}); } catch { /* already closed */ }
	}
	/** Clear the active terminal, closing its pty and optionally notifying the viewer. */
	function clearTerminal(reason?: string, notify = false): void {
		const viewerId = terminalViewer;
		if (viewerId === null && terminalPty === null) return;
		terminalViewer = null;
		releaseTerminalPty();
		if (notify && viewerId !== null) {
			const entry = viewers.get(viewerId);
			if (entry) sendTerminal(entry, reason !== undefined ? { type: "terminal-revoked", reason } : { type: "terminal-revoked" });
		}
	}

	function handleViewerTerminal(viewerId: string, entry: ViewerEntry, raw: string): void {
		if (stopped) return;
		let data: unknown;
		try { data = JSON.parse(raw); } catch { return; }
		if (!data || typeof data !== "object") return;
		const m = data as Record<string, unknown>;
		if (m.type === "terminal-request") {
			if (terminalViewer !== null) {
				if (terminalViewer === viewerId) {
					if (terminalPty) sendTerminal(entry, { type: "terminal-granted", cols: terminalPty.cols, rows: terminalPty.rows });
				} else sendTerminal(entry, { type: "terminal-denied", reason: "Another viewer has terminal access" });
				return;
			}
			if (pendingTerminal !== null) {
				if (pendingTerminal !== viewerId) sendTerminal(entry, { type: "terminal-denied", reason: "Another terminal request is pending" });
				return;
			}
			pendingTerminal = viewerId;
			emit();
			return;
		}
		if (m.type === "terminal-release") {
			if (terminalViewer === viewerId) {
				clearTerminal(undefined, false);
				emit();
			} else if (pendingTerminal === viewerId) {
				pendingTerminal = null;
				emit();
			}
			return;
		}
		if (terminalViewer !== viewerId) return;
		const pty = terminalPty;
		if (!pty) return;
		if (m.type === "terminal-input") {
			if (typeof m.data !== "string" || m.data.length > 65536) return;
			pty.write(m.data).catch(() => {});
		} else if (m.type === "terminal-resize") {
			if (typeof m.cols !== "number" || !Number.isInteger(m.cols) || m.cols < 2 || m.cols > 500) return;
			if (typeof m.rows !== "number" || !Number.isInteger(m.rows) || m.rows < 2 || m.rows > 500) return;
			try { pty.resize(m.cols, m.rows); } catch { /* ignore */ }
		}
	}

	const approveTerminal = (viewerId?: string): void => {
		if (stopped) return;
		let target: string | null = null;
		if (viewerId !== undefined) {
			if (pendingTerminal === viewerId) target = viewerId;
			else if (pendingTerminal === null && viewers.has(viewerId)) target = viewerId;
			else return;
		} else {
			target = pendingTerminal;
		}
		if (!target) return;
		const entry = viewers.get(target);
		if (!entry) return;
		if (terminalViewer === target) {
			if (pendingTerminal === target) pendingTerminal = null;
			emit();
			return;
		}
		if (terminalViewer !== null) clearTerminal("Another viewer was granted terminal access", true);
		pendingTerminal = null;
		terminalViewer = target;
		emit();
		void (async () => {
			const vm = KW.vm as KernelHandle | undefined;
			if (!vm) {
				if (stopped || terminalViewer !== target) return;
				sendTerminal(entry, { type: "terminal-error", message: "The system is not running" });
				terminalViewer = null;
				emit();
				return;
			}
			let pty: Pty;
			try {
				pty = await vm.spawn(undefined, undefined, { cols: 100, rows: 30 });
			} catch (e) {
				if (stopped || terminalViewer !== target) return;
				const message = e instanceof Error ? e.message : String(e);
				sendTerminal(entry, { type: "terminal-error", message });
				terminalViewer = null;
				emit();
				return;
			}
			if (stopped || terminalViewer !== target || entry.terminalChannel.readyState !== "open") {
				try { void pty.close().catch(() => {}); } catch { /* ignore */ }
				if (!stopped && terminalViewer === target) {
					terminalViewer = null;
					emit();
				}
				return;
			}
			terminalPty = pty;
			sendTerminal(entry, { type: "terminal-granted", cols: pty.cols, rows: pty.rows });
			emit();
			let reader: ReadableStreamDefaultReader<Uint8Array>;
			try {
				reader = pty.output.getReader();
			} catch (e) {
				const message = e instanceof Error ? e.message : String(e);
				sendTerminal(entry, { type: "terminal-error", message });
				terminalPty = null;
				terminalViewer = null;
				try { void pty.close().catch(() => {}); } catch { /* ignore */ }
				emit();
				return;
			}
			terminalReader = reader;
			void (async () => {
				let channelFailed = false;
				try {
					while (terminalPty === pty && !stopped) {
						const { value, done } = await reader.read();
						if (done) break;
						if (terminalPty !== pty || stopped) break;
						if (!value || value.byteLength === 0) continue;
						const channel = entry.terminalChannel;
						if (!channel || channel.readyState !== "open") {
							channelFailed = true;
							break;
						}
						while (channel.bufferedAmount > 1_000_000 && terminalPty === pty && !stopped && channel.readyState === "open") {
							await new Promise((resolve) => setTimeout(resolve, 10));
						}
						if (terminalPty !== pty || stopped) break;
						if (channel.readyState !== "open") {
							channelFailed = true;
							break;
						}
						try { channel.send(value as Uint8Array<ArrayBuffer>); } catch {
							channelFailed = true;
							break;
						}
					}
				} catch {
					/* output ended or was cancelled; ended settles below */
				} finally {
					if (terminalReader === reader) terminalReader = null;
				}
				if (channelFailed && terminalPty === pty && !stopped) {
					clearTerminal(undefined, false);
					emit();
				}
			})();
			pty.ended.then((end) => {
				if (terminalPty !== pty || stopped) return;
				let message: string;
				let code: number | undefined;
				let signal: number | undefined;
				if (end.type === "exit") {
					message = `Shell exited (code ${end.code})`;
					code = end.code;
				} else if (end.type === "signal") {
					message = `Shell ended by signal ${end.signal}`;
					signal = end.signal;
				} else if (end.type === "closed") {
					message = "Shell closed";
				} else {
					message = "Shell connection lost";
				}
				const endedMsg: Extract<HostTerminalMessage, { type: "terminal-ended" }> = { type: "terminal-ended", message };
				if (code !== undefined) endedMsg.code = code;
				if (signal !== undefined) endedMsg.signal = signal;
				sendTerminal(entry, endedMsg);
				if (terminalPty !== pty) return;
				terminalPty = null;
				cancelTerminalReader();
				terminalViewer = null;
				emit();
			}, (err) => {
				if (terminalPty !== pty || stopped) return;
				const message = err instanceof Error ? err.message : String(err);
				sendTerminal(entry, { type: "terminal-ended", message });
				terminalPty = null;
				cancelTerminalReader();
				terminalViewer = null;
				emit();
			});
		})();
	};
	const denyTerminal = (viewerId?: string): void => {
		if (stopped || pendingTerminal === null) return;
		if (viewerId !== undefined && viewerId !== pendingTerminal) return;
		const target = pendingTerminal;
		pendingTerminal = null;
		sendTerminal(viewers.get(target), { type: "terminal-denied", reason: "Host denied the request" });
		emit();
	};
	const revokeTerminal = (reason?: string): void => {
		if (stopped || terminalViewer === null) return;
		clearTerminal(reason, true);
		emit();
	};

	const unsubscribeStatus = signal.onStatus((st, detail) => {
		if (stopped) return;
		if (st === "open") setStatus("Waiting for viewers…");
		else if (st === "error") setStatus(`Signaling error${detail ? `: ${detail}` : ""}. Viewers cannot join.`);
		else if (st === "closed") setStatus(viewers.size ? "Signaling connection closed; existing viewers stay connected." : "Signaling connection closed. Viewers cannot join.");
	});

	function dropViewer(viewerId: string, entry?: ViewerEntry): void {
		const cur = viewers.get(viewerId);
		if (!cur || (entry && cur !== entry)) return;
		viewers.delete(viewerId);
		removeController(viewerId, undefined, false);
		pendingControl = pendingControl.filter((id) => id !== viewerId);
		if (terminalViewer === viewerId) clearTerminal(undefined, false);
		if (pendingTerminal === viewerId) pendingTerminal = null;
		cur.pc.onicecandidate = null;
		cur.pc.onconnectionstatechange = null;
		cur.channel.onopen = null;
		cur.channel.onmessage = null;
		cur.channel.onclose = null;
		cur.channel.onerror = null;
		try { cur.channel.close(); } catch { /* already closed */ }
		cur.terminalChannel.onopen = null;
		cur.terminalChannel.onmessage = null;
		cur.terminalChannel.onclose = null;
		cur.terminalChannel.onerror = null;
		try { cur.terminalChannel.close(); } catch { /* already closed */ }
		try { cur.pc.close(); } catch { /* already closed */ }
		if (!stopped) emit();
	}

	function handleMessage(msg: WireMessage): void {
		if (msg.kind === "hello") {
			handleHello(msg.from);
			return;
		}
		const entry = viewers.get(msg.from);
		if (!entry) return;
		if (msg.kind === "answer") {
			if (isSessionDescription(msg.data, "answer")) void applyAnswer(msg.from, entry, msg.data);
		} else if (msg.kind === "ice") {
			if (isIceCandidateInit(msg.data)) void applyRemoteCandidate(msg.from, entry, msg.data);
		} else if (msg.kind === "bye") {
			dropViewer(msg.from, entry);
			setStatus(viewers.size ? "A viewer left." : "Waiting for viewers…");
		}
	}

	function handleHello(viewerId: string): void {
		if (stopped || viewerId === id) return;
		const existing = viewers.get(viewerId);
		if (existing) {
			// A duplicate hello while live is ignored; a retried hello after a
			// dropped connection replaces the old peer connection with a fresh offer.
			if (existing.pc.connectionState === "connected") return;
			dropViewer(viewerId, existing);
		}
		let pc: RTCPeerConnection;
		try {
			pc = new RTCPeerConnection(RTC_CONFIG);
		} catch (e) {
			setStatus(`Could not create a connection: ${(e as Error).message}`);
			return;
		}
		let channel: RTCDataChannel;
		try {
			channel = pc.createDataChannel(WIRE_CONTROL_CHANNEL, { ordered: true });
		} catch (e) {
			try { pc.close(); } catch { /* already closed */ }
			setStatus(`Could not start remote control: ${(e as Error).message}`);
			return;
		}
		let terminalChannel: RTCDataChannel;
		try {
			terminalChannel = pc.createDataChannel(WIRE_TERMINAL_CHANNEL, { ordered: true });
		} catch (e) {
			try { channel.close(); } catch { /* ignore */ }
			try { pc.close(); } catch { /* already closed */ }
			setStatus(`Could not start terminal access: ${(e as Error).message}`);
			return;
		}
		const entry: ViewerEntry = { pc, channel, terminalChannel, offerSent: false, outgoingCandidates: [], pendingCandidates: [] };
		viewers.set(viewerId, entry);
		try {
			for (const track of capture.stream.getTracks()) pc.addTrack(track, capture.stream);
		} catch (e) {
			dropViewer(viewerId, entry);
			setStatus(`Could not share the capture: ${(e as Error).message}`);
			return;
		}
		channel.onopen = () => {
			if (stopped || viewers.get(viewerId) !== entry) return;
			if (controllers.includes(viewerId)) pushInputState(entry, viewerId, true);
		};
		channel.onmessage = (ev) => {
			if (stopped || viewers.get(viewerId) !== entry) return;
			if (typeof ev.data !== "string") return;
			handleViewerControl(viewerId, entry, ev.data);
		};
		channel.onclose = () => {
			if (viewers.get(viewerId) !== entry) return;
			let changed = false;
			if (removeController(viewerId, undefined, false)) changed = true;
			if (pendingControl.includes(viewerId)) {
				pendingControl = pendingControl.filter((id) => id !== viewerId);
				changed = true;
			}
			if (changed) emit();
		};
		channel.onerror = () => { /* close follows */ };
		terminalChannel.onmessage = (ev) => {
			if (stopped || viewers.get(viewerId) !== entry) return;
			if (typeof ev.data !== "string") return;
			handleViewerTerminal(viewerId, entry, ev.data);
		};
		terminalChannel.onclose = () => {
			if (viewers.get(viewerId) !== entry) return;
			let changed = false;
			if (terminalViewer === viewerId) {
				clearTerminal(undefined, false);
				changed = true;
			}
			if (pendingTerminal === viewerId) {
				pendingTerminal = null;
				changed = true;
			}
			if (changed) emit();
		};
		terminalChannel.onerror = () => { /* close follows */ };
		pc.onicecandidate = (ev) => {
			if (viewers.get(viewerId) !== entry || !ev.candidate) return;
			const candidate = ev.candidate.toJSON();
			if (entry.offerSent) send({ from: id, to: viewerId, kind: "ice", data: candidate });
			else entry.outgoingCandidates.push(candidate);
		};
		pc.onconnectionstatechange = () => {
			if (viewers.get(viewerId) !== entry) return;
			const st = pc.connectionState;
			if (st === "connected") {
				setStatus(viewers.size > 1 ? `${viewers.size} viewers connected.` : "Viewer connected.");
				emit();
			} else if (st === "failed" || st === "closed") {
				dropViewer(viewerId, entry);
				setStatus(viewers.size ? "A viewer disconnected." : "Waiting for viewers…");
			} else if (st === "disconnected") {
				let changed = false;
				if (removeController(viewerId, undefined, false)) changed = true;
				if (pendingControl.includes(viewerId)) {
					pendingControl = pendingControl.filter((id) => id !== viewerId);
					changed = true;
				}
				if (terminalViewer === viewerId) {
					clearTerminal(undefined, false);
					changed = true;
				}
				if (pendingTerminal === viewerId) {
					pendingTerminal = null;
					changed = true;
				}
				const next = "A viewer disconnected; waiting for it to reconnect…";
				if (status !== next) setStatus(next);
				else if (changed) emit();
			}
		};
		status = "Viewer joining…";
		emit();
		void (async () => {
			try {
				const offer = await pc.createOffer();
				if (stopped || viewers.get(viewerId) !== entry) return;
				await pc.setLocalDescription(offer);
				if (stopped || viewers.get(viewerId) !== entry) return;
				entry.offerSent = true;
				send({ from: id, to: viewerId, kind: "offer", data: { type: offer.type, sdp: offer.sdp } });
				const queued = entry.outgoingCandidates;
				entry.outgoingCandidates = [];
				for (const candidate of queued) send({ from: id, to: viewerId, kind: "ice", data: candidate });
			} catch (e) {
				if (viewers.get(viewerId) !== entry) return;
				dropViewer(viewerId, entry);
				setStatus(`Could not start the viewer's connection: ${(e as Error).message}`);
			}
		})();
	}

	async function applyAnswer(viewerId: string, entry: ViewerEntry, data: RTCSessionDescriptionInit): Promise<void> {
		if (entry.pc.remoteDescription) return;
		try {
			await entry.pc.setRemoteDescription(data);
			if (stopped || viewers.get(viewerId) !== entry) return;
			const queued = entry.pendingCandidates;
			entry.pendingCandidates = [];
			for (const candidate of queued) {
				try { await entry.pc.addIceCandidate(candidate); } catch (e) { console.warn("[wire] could not add viewer candidate", e); }
			}
		} catch (e) {
			if (stopped || viewers.get(viewerId) !== entry) return;
			dropViewer(viewerId, entry);
			setStatus(`Could not connect to viewer: ${(e as Error).message}`);
		}
	}

	async function applyRemoteCandidate(viewerId: string, entry: ViewerEntry, candidate: RTCIceCandidateInit): Promise<void> {
		if (viewers.get(viewerId) !== entry) return;
		if (!entry.pc.remoteDescription) {
			entry.pendingCandidates.push(candidate);
			return;
		}
		try {
			await entry.pc.addIceCandidate(candidate);
		} catch (e) {
			if (viewers.get(viewerId) === entry) console.warn("[wire] could not add viewer candidate", e);
		}
	}

	const tracks = capture.stream.getTracks();
	const onTrackEnded = (): void => {
		if (stopped) return;
		stop(capture.mode === "screen" ? "Screen sharing ended." : "Guest display capture ended.");
	};
	for (const track of tracks) track.addEventListener("ended", onTrackEnded);

	const unsubscribeMessage = signal.onMessage((msg) => {
		if (!stopped) handleMessage(msg);
	});

	function stop(reason = "Sharing stopped."): void {
		if (stopped) return;
		stopped = true;
		unsubscribeStatus();
		unsubscribeMessage();
		stopControlPolling();
		pendingControl = [];
		controllers = [];
		lastInputStates.clear();
		pendingTerminal = null;
		clearTerminal(undefined, false);
		try { evdev()?.releaseAll(); } catch { /* ignore */ }
		for (const track of tracks) {
			try { track.removeEventListener("ended", onTrackEnded); } catch { /* ignore */ }
		}
		try { signal.send({ from: id, kind: "bye" }); } catch { /* closed */ }
		for (const [viewerId, entry] of [...viewers]) dropViewer(viewerId, entry);
		viewers.clear();
		try { capture.stop(); } catch { /* ignore */ }
		try { signal.close(); } catch { /* ignore */ }
		status = reason;
		emit();
		try { opts.onStop?.(reason); } catch (e) { console.error("[wire] onStop failed", e); }
	}

	const session: HostSession = {
		room,
		shareUrl,
		id,
		snapshot: () => snap,
		subscribe(fn) {
			listeners.add(fn);
			return () => { listeners.delete(fn); };
		},
		approveControl,
		denyControl,
		revokeControl,
		approveTerminal,
		denyTerminal,
		revokeTerminal,
		stop: (reason) => stop(reason),
	};
	emit();
	return session;
}
