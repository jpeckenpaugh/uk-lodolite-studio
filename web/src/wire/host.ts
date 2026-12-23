// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
// Wire's host session: one RTCPeerConnection per viewer, fed by the captured
// stream (capture.ts), signaled over a room relay (signal.ts).
//
// The host creates a random 12-character room id; its share link is
// `${location.origin}/?wire=${room}`. A viewer broadcasts `hello`; the host
// answers with a targeted `offer`, the viewer with an `answer`, and both
// trickle `ice` candidates (buffered until the remote description is set).
// The host tracks each viewer's connection state, drops it on failed,
// closed or the viewer's `bye`, and on stop sends `bye`, closes every
// peer connection, stops the capture's tracks and closes the signal.
// If the captured track ends (the browser's "Stop sharing"), the session
// stops itself.
import { RTC_CONFIG, isIceCandidateInit, isSessionDescription, newRoomId, randomId } from "./types.ts";
import type { WireMessage, WireSignal } from "./types.ts";
import { createSignal } from "./signal.ts";
import type { WireCapture } from "./capture.ts";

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
	stop(reason?: string): void;
}

interface ViewerEntry {
	pc: RTCPeerConnection;
	offerSent: boolean;
	outgoingCandidates: RTCIceCandidateInit[];
	pendingCandidates: RTCIceCandidateInit[];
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
	let snap: HostSnapshot = { room, shareUrl, mode: capture.mode, id, signalKind, viewers: 0, connected: 0, status };

	const connectedCount = (): number => {
		let n = 0;
		for (const entry of viewers.values()) if (entry.pc.connectionState === "connected") n++;
		return n;
	};
	const emit = (): void => {
		snap = { room, shareUrl, mode: capture.mode, id, signalKind, viewers: viewers.size, connected: connectedCount(), status };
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
		cur.pc.onicecandidate = null;
		cur.pc.onconnectionstatechange = null;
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
		const entry: ViewerEntry = { pc, offerSent: false, outgoingCandidates: [], pendingCandidates: [] };
		viewers.set(viewerId, entry);
		try {
			for (const track of capture.stream.getTracks()) pc.addTrack(track, capture.stream);
		} catch (e) {
			dropViewer(viewerId, entry);
			setStatus(`Could not share the capture: ${(e as Error).message}`);
			return;
		}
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
				setStatus("A viewer disconnected; waiting for it to reconnect…");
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
		stop: (reason) => stop(reason),
	};
	emit();
	return session;
}
