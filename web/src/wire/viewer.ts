// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
// Wire's viewer session: watches a host's session read-only, with optional
// viewer-requested remote control of the host's guest display.
//
// The viewer connects to the room relay (signal.ts), sends `hello` on
// connect and repeats it every 2 s until an offer arrives. On the host's
// `offer` it creates an RTCPeerConnection, sets the remote description,
// answers, trickles ICE and plays the received video track. ICE candidates
// that arrive before the remote description are buffered. It stops on the
// host's `bye` ("Host ended the session"), reports connection failures as
// "Disconnected/reconnecting…" and reconnects to the relay and asks again.
// retry() resets everything for the UI's Reconnect button; stop() cleans up.
//
// Remote control uses the ordered "wire-control" DataChannel the host adds to
// each connection: the viewer requests it (queued until the channel opens),
// the host grants, denies or revokes it, and while granted the viewer sends
// keyboard, pointer, button and wheel input messages. The viewer's snapshot
// carries the control phase (plus any message) and the guest's open input
// devices reported by the host.
//
// Terminal access uses a second ordered "wire-terminal" DataChannel. The
// viewer requests a guest shell; once granted it sends JSON input/resize
// messages and receives raw pty output as binary messages. Its snapshot
// carries the terminal phase, message and initial size.
import { RTC_CONFIG, WIRE_CONTROL_CHANNEL, WIRE_TERMINAL_CHANNEL, isIceCandidateInit, isSessionDescription, randomId } from "./types.ts";
import type { RemoteInputState, SignalKind, SignalStatus, ViewerControlMessage, ViewerControlState, ViewerTerminalMessage, ViewerTerminalState, WireKeyModifiers, WireMessage, WireSignal } from "./types.ts";
import { createSignal } from "./signal.ts";

export type ViewerPhase = "waiting" | "connected" | "ended" | "disconnected" | "error";

export interface ViewerSnapshot {
	room: string;
	phase: ViewerPhase;
	/** The status line shown by the viewer UI. */
	status: string;
	/** The host's video stream, once a track arrives. */
	stream: MediaStream | null;
	signalKind: SignalKind;
	/** Remote-control request/grant state. */
	control: ViewerControlState;
	/** Terminal-access request/grant state. */
	terminal: ViewerTerminalState;
	/** The guest's input devices currently open. */
	input: RemoteInputState;
}

export interface ViewerOptions {
	room: string;
	/** Signal URL override (default: ?wireSignal / __KW_WIRE__ / BroadcastChannel). */
	signalUrl?: string | null;
	onUpdate?: (snapshot: ViewerSnapshot) => void;
}

export interface ViewerSession {
	readonly room: string;
	readonly id: string;
	snapshot(): ViewerSnapshot;
	subscribe(fn: () => void): () => void;
	/** Ask the host for control of the guest display. */
	requestControl(): void;
	/** Give up requesting/held control. */
	releaseControl(): void;
	sendKey(code: string, down: boolean, mods?: WireKeyModifiers): void;
	/** Absolute pointer position, normalized 0..1. */
	sendPointer(x: number, y: number): void;
	/** Relative mouse movement (pixels). */
	sendMove(dx: number, dy: number): void;
	/** Mouse button (0 left, 1 middle, 2 right). */
	sendButton(button: number, down: boolean): void;
	/** Wheel clicks, positive = up/away. */
	sendWheel(delta: number): void;
	/** Ask the host for a guest shell terminal. */
	requestTerminal(): void;
	/** Give up requesting/held terminal access. */
	releaseTerminal(): void;
	/** Send input bytes to the guest shell (while granted). */
	sendTerminalInput(data: string): void;
	/** Set the shell's terminal size (while granted). */
	resizeTerminal(cols: number, rows: number): void;
	/** Subscribe to raw terminal output chunks; returns an unsubscribe function. */
	onTerminalData(fn: (chunk: Uint8Array) => void): () => void;
	/** Reset and connect again (the viewer UI's Reconnect). */
	retry(): void;
	stop(): void;
}

const HELLO_MS = 2000;
const RECONNECT_MS = 2000;
const MAX_CODE = 64;
const MAX_MOVE = 2000;
const MAX_WHEEL = 10;
const MAX_TERMINAL_INPUT = 65536;
const MIN_TERM_SIZE = 2;
const MAX_TERM_SIZE = 500;
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const emptyInput = (): RemoteInputState => ({ keyboard: false, mouse: false, tablet: false });

/** Start watching `room`; returns the session immediately. */
export function startViewerSession(opts: ViewerOptions): ViewerSession {
	const room = opts.room;
	const id = randomId(8);
	const listeners = new Set<() => void>();
	let stopped = false;
	let signal: WireSignal | null = null;
	let signalKind: SignalKind = "broadcast";
	let phase: ViewerPhase = "waiting";
	let status = "Waiting for host…";
	let stream: MediaStream | null = null;
	let hostId: string | null = null;
	let pc: RTCPeerConnection | null = null;
	let offerReceived = false;
	let pendingCandidates: RTCIceCandidateInit[] = [];
	let helloTimer: ReturnType<typeof setInterval> | null = null;
	let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
	let generation = 0;
	let control: ViewerControlState = { phase: "none" };
	let input: RemoteInputState = emptyInput();
	let controlChannel: RTCDataChannel | null = null;
	let controlPending = false;
	let terminal: ViewerTerminalState = { phase: "none" };
	let terminalChannel: RTCDataChannel | null = null;
	let terminalPending = false;
	const terminalDataHandlers = new Set<(chunk: Uint8Array) => void>();
	/** Output that arrived before the viewer UI subscribed (e.g. the first shell prompt). */
	const terminalBacklog: Uint8Array[] = [];
	let terminalBacklogBytes = 0;
	const MAX_TERMINAL_BACKLOG = 256 * 1024;
	let snap: ViewerSnapshot = { room, phase, status, stream, signalKind, control, terminal, input };

	const emit = (): void => {
		snap = { room, phase, status, stream, signalKind, control, terminal, input };
		for (const fn of [...listeners]) {
			try { fn(); } catch (e) { console.error("[wire] viewer listener failed", e); }
		}
		try { opts.onUpdate?.(snap); } catch (e) { console.error("[wire] onUpdate failed", e); }
	};
	const update = (patch: Partial<Pick<ViewerSnapshot, "phase" | "status" | "stream" | "signalKind">>): void => {
		if (patch.phase !== undefined) phase = patch.phase;
		if (patch.status !== undefined) status = patch.status;
		if (patch.stream !== undefined) stream = patch.stream;
		if (patch.signalKind !== undefined) signalKind = patch.signalKind;
		emit();
	};

	function clearHello(): void {
		if (helloTimer !== null) {
			clearInterval(helloTimer);
			helloTimer = null;
		}
	}
	function clearReconnect(): void {
		if (reconnectTimer !== null) {
			clearTimeout(reconnectTimer);
			reconnectTimer = null;
		}
	}
	function send(msg: WireMessage): void {
		try { signal?.send(msg); } catch { /* closed */ }
	}
	function sendHello(): void {
		if (stopped || offerReceived || phase === "ended") return;
		if (signal && signal.status === "open") send({ from: id, kind: "hello" });
	}
	function startHello(): void {
		clearHello();
		sendHello();
		helloTimer = setInterval(sendHello, HELLO_MS);
	}

	// ---- remote control -----------------------------------------------------
	function sendControlMessage(channel: RTCDataChannel, msg: ViewerControlMessage): boolean {
		if (channel.readyState !== "open") return false;
		try {
			channel.send(JSON.stringify(msg));
			return true;
		} catch {
			return false;
		}
	}
	function resetControl(): void {
		controlPending = false;
		control = { phase: "none" };
		input = emptyInput();
	}
	function closeControlChannel(): void {
		const channel = controlChannel;
		controlChannel = null;
		if (!channel) return;
		channel.onopen = null;
		channel.onmessage = null;
		channel.onclose = null;
		channel.onerror = null;
		try { channel.close(); } catch { /* already closed */ }
	}
	function flushControlRequest(channel: RTCDataChannel): void {
		if (controlChannel !== channel || !controlPending || control.phase !== "requesting") return;
		if (channel.readyState !== "open") return;
		if (sendControlMessage(channel, { type: "control-request" })) controlPending = false;
	}
	function handleControlMessage(raw: string): void {
		let data: unknown;
		try { data = JSON.parse(raw); } catch { return; }
		if (!data || typeof data !== "object") return;
		const m = data as { type?: unknown; reason?: unknown; keyboard?: unknown; mouse?: unknown; tablet?: unknown };
		if (m.type === "control-granted") {
			controlPending = false;
			control = { phase: "granted" };
			emit();
		} else if (m.type === "control-denied") {
			controlPending = false;
			control = typeof m.reason === "string" ? { phase: "denied", message: m.reason } : { phase: "denied" };
			input = emptyInput();
			emit();
		} else if (m.type === "control-revoked") {
			controlPending = false;
			control = typeof m.reason === "string" ? { phase: "revoked", message: m.reason } : { phase: "revoked" };
			input = emptyInput();
			emit();
		} else if (m.type === "input-state") {
			if (typeof m.keyboard !== "boolean" || typeof m.mouse !== "boolean" || typeof m.tablet !== "boolean") return;
			input = { keyboard: m.keyboard, mouse: m.mouse, tablet: m.tablet };
			emit();
		}
	}
	function attachControlChannel(channel: RTCDataChannel): void {
		if (controlChannel) closeControlChannel();
		controlChannel = channel;
		channel.onopen = () => {
			if (controlChannel !== channel || stopped) return;
			flushControlRequest(channel);
		};
		channel.onmessage = (ev) => {
			if (controlChannel !== channel || stopped) return;
			if (typeof ev.data !== "string") return;
			handleControlMessage(ev.data);
		};
		channel.onclose = () => {
			if (controlChannel !== channel) return;
			controlChannel = null;
			let changed = false;
			if (controlPending || control.phase === "requesting") {
				controlPending = false;
				control = { phase: "none" };
				changed = true;
			} else if (control.phase === "granted") {
				control = { phase: "revoked", message: "Control connection closed" };
				changed = true;
			}
			if (input.keyboard || input.mouse || input.tablet) {
				input = emptyInput();
				changed = true;
			}
			if (changed) emit();
		};
		channel.onerror = () => { /* close follows */ };
		if (channel.readyState === "open") flushControlRequest(channel);
	}
	function readyControlChannel(): RTCDataChannel | null {
		return control.phase === "granted" && controlChannel && controlChannel.readyState === "open" ? controlChannel : null;
	}

	function requestControl(): void {
		if (stopped || phase === "ended") return;
		if (control.phase === "requesting" || control.phase === "granted") return;
		controlPending = true;
		control = { phase: "requesting" };
		emit();
		const channel = controlChannel;
		if (channel && sendControlMessage(channel, { type: "control-request" })) controlPending = false;
	}
	function releaseControl(): void {
		if (stopped) return;
		const channel = controlChannel;
		if (channel && channel.readyState === "open") sendControlMessage(channel, { type: "control-release" });
		controlPending = false;
		control = { phase: "none" };
		input = emptyInput();
		emit();
	}
	function sendKey(code: string, down: boolean, mods?: WireKeyModifiers): void {
		const channel = readyControlChannel();
		if (!channel) return;
		if (typeof code !== "string" || code.length === 0 || code.length > MAX_CODE || typeof down !== "boolean") return;
		const msg: ViewerControlMessage = { type: "input-key", code, down };
		if (mods && typeof mods === "object") {
			if (typeof mods.key === "string" && mods.key.length <= 32) msg.key = mods.key;
			if (typeof mods.ctrl === "boolean") msg.ctrl = mods.ctrl;
			if (typeof mods.alt === "boolean") msg.alt = mods.alt;
			if (typeof mods.shift === "boolean") msg.shift = mods.shift;
			if (typeof mods.meta === "boolean") msg.meta = mods.meta;
			if (typeof mods.repeat === "boolean") msg.repeat = mods.repeat;
		}
		sendControlMessage(channel, msg);
	}
	function sendPointer(x: number, y: number): void {
		const channel = readyControlChannel();
		if (!channel) return;
		if (!Number.isFinite(x) || !Number.isFinite(y)) return;
		sendControlMessage(channel, { type: "input-pointer", x: clamp(x, 0, 1), y: clamp(y, 0, 1) });
	}
	function sendMove(dx: number, dy: number): void {
		const channel = readyControlChannel();
		if (!channel) return;
		if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
		sendControlMessage(channel, { type: "input-move", dx: clamp(dx, -MAX_MOVE, MAX_MOVE), dy: clamp(dy, -MAX_MOVE, MAX_MOVE) });
	}
	function sendButton(button: number, down: boolean): void {
		const channel = readyControlChannel();
		if (!channel) return;
		if (!Number.isInteger(button) || button < 0 || button > 2 || typeof down !== "boolean") return;
		sendControlMessage(channel, { type: "input-button", button, down });
	}
	function sendWheel(delta: number): void {
		const channel = readyControlChannel();
		if (!channel) return;
		if (!Number.isFinite(delta)) return;
		sendControlMessage(channel, { type: "input-wheel", delta: clamp(delta, -MAX_WHEEL, MAX_WHEEL) });
	}

	// ---- terminal access ----------------------------------------------------
	function sendTerminalMessage(channel: RTCDataChannel, msg: ViewerTerminalMessage): boolean {
		if (channel.readyState !== "open") return false;
		try {
			channel.send(JSON.stringify(msg));
			return true;
		} catch {
			return false;
		}
	}
	function clearTerminalBacklog(): void {
		terminalBacklog.length = 0;
		terminalBacklogBytes = 0;
	}
	function resetTerminal(): void {
		terminalPending = false;
		terminal = { phase: "none" };
		clearTerminalBacklog();
	}
	function closeTerminalChannel(): void {
		const channel = terminalChannel;
		terminalChannel = null;
		if (!channel) return;
		channel.onopen = null;
		channel.onmessage = null;
		channel.onclose = null;
		channel.onerror = null;
		try { channel.close(); } catch { /* already closed */ }
	}
	function flushTerminalRequest(channel: RTCDataChannel): void {
		if (terminalChannel !== channel || !terminalPending || terminal.phase !== "requesting") return;
		if (channel.readyState !== "open") return;
		if (sendTerminalMessage(channel, { type: "terminal-request" })) terminalPending = false;
	}
	function handleTerminalMessage(raw: string): void {
		let data: unknown;
		try { data = JSON.parse(raw); } catch { return; }
		if (!data || typeof data !== "object") return;
		const m = data as Record<string, unknown>;
		if (m.type === "terminal-granted") {
			if (typeof m.cols !== "number" || !Number.isInteger(m.cols) || m.cols < MIN_TERM_SIZE || m.cols > MAX_TERM_SIZE) return;
			if (typeof m.rows !== "number" || !Number.isInteger(m.rows) || m.rows < MIN_TERM_SIZE || m.rows > MAX_TERM_SIZE) return;
			terminalPending = false;
			clearTerminalBacklog();
			terminal = { phase: "granted", cols: m.cols, rows: m.rows };
			emit();
		} else if (m.type === "terminal-denied") {
			terminalPending = false;
			terminal = typeof m.reason === "string" ? { phase: "denied", message: m.reason } : { phase: "denied" };
			emit();
		} else if (m.type === "terminal-revoked") {
			terminalPending = false;
			terminal = typeof m.reason === "string" ? { phase: "revoked", message: m.reason } : { phase: "revoked" };
			emit();
		} else if (m.type === "terminal-ended") {
			terminalPending = false;
			terminal = typeof m.message === "string" ? { phase: "ended", message: m.message } : { phase: "ended" };
			emit();
		} else if (m.type === "terminal-error") {
			terminalPending = false;
			terminal = { phase: "error", message: typeof m.message === "string" ? m.message : "Terminal error" };
			emit();
		}
	}
	function attachTerminalChannel(channel: RTCDataChannel): void {
		if (terminalChannel) closeTerminalChannel();
		terminalChannel = channel;
		channel.binaryType = "arraybuffer";
		channel.onopen = () => {
			if (terminalChannel !== channel || stopped) return;
			flushTerminalRequest(channel);
		};
		channel.onmessage = (ev) => {
			if (terminalChannel !== channel || stopped) return;
			const data: unknown = ev.data;
			if (typeof data === "string") {
				handleTerminalMessage(data);
				return;
			}
			const deliver = (chunk: Uint8Array): void => {
				if (terminalChannel !== channel || stopped || chunk.byteLength === 0) return;
				if (terminalDataHandlers.size === 0) {
					// Keep early output until the viewer terminal mounts and subscribes.
					terminalBacklog.push(chunk);
					terminalBacklogBytes += chunk.byteLength;
					while (terminalBacklogBytes > MAX_TERMINAL_BACKLOG && terminalBacklog.length > 1) {
						const old = terminalBacklog.shift()!;
						terminalBacklogBytes -= old.byteLength;
					}
					return;
				}
				for (const fn of [...terminalDataHandlers]) {
					try { fn(chunk); } catch (e) { console.error("[wire] terminal data handler failed", e); }
				}
			};
			if (data instanceof ArrayBuffer) {
				deliver(new Uint8Array(data));
			} else if (ArrayBuffer.isView(data)) {
				const view = data as ArrayBufferView;
				deliver(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
			} else if (typeof Blob !== "undefined" && data instanceof Blob) {
				void data.arrayBuffer().then((buf) => deliver(new Uint8Array(buf))).catch(() => {});
			}
		};
		channel.onclose = () => {
			if (terminalChannel !== channel) return;
			terminalChannel = null;
			let changed = false;
			if (terminalPending || terminal.phase === "requesting") {
				terminalPending = false;
				terminal = { phase: "none" };
				changed = true;
			} else if (terminal.phase === "granted") {
				terminal = { phase: "revoked", message: "Terminal connection closed" };
				changed = true;
			}
			if (changed) emit();
		};
		channel.onerror = () => { /* close follows */ };
		if (channel.readyState === "open") flushTerminalRequest(channel);
	}
	function requestTerminal(): void {
		if (stopped || phase === "ended") return;
		if (terminal.phase === "requesting" || terminal.phase === "granted") return;
		terminalPending = true;
		terminal = { phase: "requesting" };
		emit();
		const channel = terminalChannel;
		if (channel && sendTerminalMessage(channel, { type: "terminal-request" })) terminalPending = false;
	}
	function releaseTerminal(): void {
		if (stopped) return;
		const channel = terminalChannel;
		if (channel && channel.readyState === "open") sendTerminalMessage(channel, { type: "terminal-release" });
		terminalPending = false;
		terminal = { phase: "none" };
		emit();
	}
	function sendTerminalInput(data: string): void {
		if (terminal.phase !== "granted") return;
		const channel = terminalChannel;
		if (!channel || channel.readyState !== "open") return;
		if (typeof data !== "string" || data.length > MAX_TERMINAL_INPUT) return;
		sendTerminalMessage(channel, { type: "terminal-input", data });
	}
	function resizeTerminal(cols: number, rows: number): void {
		if (terminal.phase !== "granted") return;
		const channel = terminalChannel;
		if (!channel || channel.readyState !== "open") return;
		if (!Number.isInteger(cols) || cols < MIN_TERM_SIZE || cols > MAX_TERM_SIZE) return;
		if (!Number.isInteger(rows) || rows < MIN_TERM_SIZE || rows > MAX_TERM_SIZE) return;
		sendTerminalMessage(channel, { type: "terminal-resize", cols, rows });
	}
	function onTerminalData(fn: (chunk: Uint8Array) => void): () => void {
		if (typeof fn !== "function") return () => {};
		terminalDataHandlers.add(fn);
		if (terminalBacklog.length) {
			const queued = terminalBacklog.splice(0);
			terminalBacklogBytes = 0;
			for (const chunk of queued) {
				try { fn(chunk); } catch (e) { console.error("[wire] terminal data handler failed", e); }
			}
		}
		return () => { terminalDataHandlers.delete(fn); };
	}

	function closePc(): void {
		closeControlChannel();
		closeTerminalChannel();
		if (pc) {
			pc.onicecandidate = null;
			pc.ontrack = null;
			pc.onconnectionstatechange = null;
			pc.ondatachannel = null;
			try { pc.close(); } catch { /* already closed */ }
			pc = null;
		}
		if (stream) {
			for (const track of stream.getTracks()) {
				try { track.stop(); } catch { /* already ended */ }
			}
			stream = null;
		}
	}

	function closeSignal(): void {
		generation++;
		if (signal) {
			const old = signal;
			signal = null;
			try { old.close(); } catch { /* already closed */ }
		}
	}

	function scheduleReconnect(delay = RECONNECT_MS): void {
		if (stopped || reconnectTimer !== null || phase === "ended") return;
		reconnectTimer = setTimeout(() => {
			reconnectTimer = null;
			if (stopped || phase === "ended") return;
			if (pc?.connectionState === "connected") {
				// The media path is fine: reconnect only the relay.
				connectSignal();
				return;
			}
			clearHello();
			offerReceived = false;
			hostId = null;
			pendingCandidates = [];
			closePc();
			resetControl();
			resetTerminal();
			phase = "disconnected";
			status = "Disconnected/reconnecting…";
			emit();
			connectSignal();
		}, delay);
	}

	function handlePeerFailure(): void {
		if (stopped || phase === "ended") return;
		clearHello();
		offerReceived = false;
		hostId = null;
		pendingCandidates = [];
		closePc();
		resetControl();
		resetTerminal();
		phase = "disconnected";
		status = "Disconnected/reconnecting…";
		emit();
		scheduleReconnect();
	}

	function handleBye(): void {
		clearHello();
		clearReconnect();
		closePc();
		resetControl();
		resetTerminal();
		hostId = null;
		offerReceived = false;
		pendingCandidates = [];
		closeSignal();
		phase = "ended";
		status = "Host ended the session";
		stream = null;
		emit();
	}

	function handleSignalStatus(st: SignalStatus): void {
		if (stopped || phase === "ended") return;
		if (st === "open") {
			if (phase === "error") {
				phase = "waiting";
				status = "Waiting for host…";
			}
			if (!offerReceived) startHello();
			emit();
		} else if (st === "error" || st === "closed") {
			if (pc?.connectionState === "connected") {
				// The media path is fine: reconnect only the relay.
				scheduleReconnect();
				return;
			}
			phase = "disconnected";
			status = "Disconnected/reconnecting…";
			emit();
			scheduleReconnect();
		}
	}

	async function handleOffer(from: string, data: unknown): Promise<void> {
		if (stopped || phase === "ended" || !isSessionDescription(data, "offer")) return;
		hostId = from;
		offerReceived = true;
		clearHello();
		clearReconnect();
		const wasRequesting = control.phase === "requesting";
		closePc();
		if (wasRequesting) {
			controlPending = true;
			control = { phase: "requesting" };
			input = emptyInput();
		} else {
			resetControl();
		}
		resetTerminal();
		phase = "waiting";
		status = "Waiting for host…";
		stream = null;
		emit();
		let next: RTCPeerConnection;
		try {
			next = new RTCPeerConnection(RTC_CONFIG);
		} catch (e) {
			phase = "error";
			status = `Could not start playback: ${(e as Error).message}`;
			emit();
			return;
		}
		pc = next;
		next.ondatachannel = (ev) => {
			if (pc !== next || stopped) return;
			if (ev.channel.label === WIRE_CONTROL_CHANNEL) attachControlChannel(ev.channel);
			else if (ev.channel.label === WIRE_TERMINAL_CHANNEL) attachTerminalChannel(ev.channel);
		};
		const remote = new MediaStream();
		next.ontrack = (ev) => {
			if (pc !== next || stopped) return;
			const incoming = ev.streams[0] ?? remote;
			if (!ev.streams[0]) {
				try { remote.addTrack(ev.track); } catch { /* already added */ }
			}
			update({ stream: incoming });
		};
		next.onicecandidate = (ev) => {
			if (pc !== next || !ev.candidate) return;
			send({ from: id, ...(hostId ? { to: hostId } : {}), kind: "ice", data: ev.candidate.toJSON() });
		};
		next.onconnectionstatechange = () => {
			if (pc !== next || stopped) return;
			const st = next.connectionState;
			if (st === "connected") {
				clearReconnect();
				update({ phase: "connected", status: "Connected" });
			} else if (st === "disconnected") {
				resetControl();
				resetTerminal();
				update({ phase: "disconnected", status: "Disconnected/reconnecting…" });
				scheduleReconnect();
			} else if (st === "failed" || st === "closed") {
				handlePeerFailure();
			}
		};
		try {
			await next.setRemoteDescription(data);
			if (pc !== next || stopped) return;
			const queued = pendingCandidates;
			pendingCandidates = [];
			for (const candidate of queued) {
				try { await next.addIceCandidate(candidate); } catch { /* stale candidate */ }
			}
			if (pc !== next || stopped) return;
			const answer = await next.createAnswer();
			if (pc !== next || stopped) return;
			await next.setLocalDescription(answer);
			if (pc !== next || stopped) return;
			send({ from: id, ...(hostId ? { to: hostId } : {}), kind: "answer", data: { type: answer.type, sdp: answer.sdp } });
		} catch (e) {
			if (pc !== next || stopped) return;
			console.warn("[wire] could not answer the host", e);
			handlePeerFailure();
		}
	}

	async function handleRemoteCandidate(candidate: RTCIceCandidateInit): Promise<void> {
		if (stopped || phase === "ended") return;
		if (!pc || !pc.remoteDescription) {
			pendingCandidates.push(candidate);
			return;
		}
		const current = pc;
		try {
			await current.addIceCandidate(candidate);
		} catch (e) {
			if (pc === current) console.warn("[wire] could not add host candidate", e);
		}
	}

	function handleMessage(msg: WireMessage): void {
		if (stopped || phase === "ended") return;
		if (msg.kind === "offer") {
			void handleOffer(msg.from, msg.data);
		} else if (msg.kind === "ice") {
			if (hostId && msg.from !== hostId) return;
			if (isIceCandidateInit(msg.data)) void handleRemoteCandidate(msg.data);
		} else if (msg.kind === "bye") {
			if (hostId && msg.from !== hostId) return;
			handleBye();
		}
	}

	function connectSignal(): void {
		if (stopped) return;
		clearReconnect();
		if (signal) {
			const old = signal;
			signal = null;
			try { old.close(); } catch { /* already closed */ }
		}
		const gen = ++generation;
		let next: WireSignal;
		try {
			next = createSignal(room, id, opts.signalUrl);
		} catch (e) {
			phase = "error";
			status = `Wire signaling is unavailable: ${(e as Error).message}`;
			emit();
			return;
		}
		signal = next;
		signalKind = next.kind;
		next.onMessage((msg) => {
			if (gen !== generation || stopped) return;
			handleMessage(msg);
		});
		next.onStatus((st) => {
			if (gen !== generation || stopped) return;
			handleSignalStatus(st);
		});
		emit();
	}

	function retry(): void {
		if (stopped) return;
		clearHello();
		clearReconnect();
		offerReceived = false;
		hostId = null;
		pendingCandidates = [];
		closePc();
		resetControl();
		resetTerminal();
		closeSignal();
		phase = "waiting";
		status = "Waiting for host…";
		stream = null;
		emit();
		connectSignal();
	}

	function stop(): void {
		if (stopped) return;
		stopped = true;
		clearHello();
		clearReconnect();
		try {
			if (signal && signal.status === "open" && hostId) signal.send({ from: id, to: hostId, kind: "bye" });
		} catch { /* closed */ }
		closePc();
		resetControl();
		resetTerminal();
		closeSignal();
		phase = "ended";
		status = "Disconnected";
		stream = null;
		emit();
	}

	connectSignal();
	return {
		room,
		id,
		snapshot: () => snap,
		subscribe(fn) {
			listeners.add(fn);
			return () => { listeners.delete(fn); };
		},
		requestControl,
		releaseControl,
		sendKey,
		sendPointer,
		sendMove,
		sendButton,
		sendWheel,
		requestTerminal,
		releaseTerminal,
		sendTerminalInput,
		resizeTerminal,
		onTerminalData,
		retry,
		stop,
	};
}
