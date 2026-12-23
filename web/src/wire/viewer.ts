// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
// Wire's viewer session: watches a host's session read-only.
//
// The viewer connects to the room relay (signal.ts), sends `hello` on
// connect and repeats it every 2 s until an offer arrives. On the host's
// `offer` it creates an RTCPeerConnection, sets the remote description,
// answers, trickles ICE and plays the received video track. ICE candidates
// that arrive before the remote description are buffered. It stops on the
// host's `bye` ("Host ended the session"), reports connection failures as
// "Disconnected/reconnecting…" and reconnects to the relay and asks again.
// retry() resets everything for the UI's Reconnect button; stop() cleans up.
import { RTC_CONFIG, isIceCandidateInit, isSessionDescription, randomId } from "./types.ts";
import type { SignalKind, SignalStatus, WireMessage, WireSignal } from "./types.ts";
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
	/** Reset and connect again (the viewer UI's Reconnect). */
	retry(): void;
	stop(): void;
}

const HELLO_MS = 2000;
const RECONNECT_MS = 2000;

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
	let snap: ViewerSnapshot = { room, phase, status, stream, signalKind };

	const emit = (): void => {
		snap = { room, phase, status, stream, signalKind };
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

	function closePc(): void {
		if (pc) {
			pc.onicecandidate = null;
			pc.ontrack = null;
			pc.onconnectionstatechange = null;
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
		phase = "disconnected";
		status = "Disconnected/reconnecting…";
		emit();
		scheduleReconnect();
	}

	function handleBye(): void {
		clearHello();
		clearReconnect();
		closePc();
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
		closePc();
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
		retry,
		stop,
	};
}
