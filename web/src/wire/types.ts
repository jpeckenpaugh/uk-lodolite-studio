// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
// Wire's shared types: the room relay protocol (signal.ts), ids, room
// validation, SDP/candidate checks and the WebRTC configuration used by
// host.ts and viewer.ts.
//
// A room relay carries JSON messages of the shape WireMessage:
//   { from: string, to?: string, kind: "hello"|"offer"|"answer"|"ice"|"bye", data?: unknown }
// Clients ignore messages from themselves; a message with `to` is only for
// that client (its id), and one without `to` is a broadcast to the room.
// Offers and answers carry an RTCSessionDescriptionInit in `data`; ice
// carries an RTCIceCandidateInit; hello and bye carry nothing.

/** The room relay message kinds. */
export type WireKind = "hello" | "offer" | "answer" | "ice" | "bye";

/** One message on the room relay. */
export interface WireMessage {
	/** The sender's client id (signal layer sets it if missing). */
	from: string;
	/** The recipient's client id; absent for a broadcast. */
	to?: string;
	kind: WireKind;
	/** SDP for offer/answer, RTCIceCandidateInit for ice. */
	data?: unknown;
}

/** How the room relay is carried: a WebSocket server or same-browser BroadcastChannel. */
export type SignalKind = "websocket" | "broadcast";

/** A signal transport's connection state. */
export type SignalStatus = "connecting" | "open" | "closed" | "error";

/** One client's connection to a room relay (signal.ts). */
export interface WireSignal {
	/** This client's id in the room. */
	readonly id: string;
	kind: SignalKind;
	status: SignalStatus;
	send(msg: WireMessage): void;
	close(): void;
	/** Messages addressed to this client or broadcast (never its own). */
	onMessage(fn: (msg: WireMessage) => void): () => void;
	/** Status changes; called at once with the current status. */
	onStatus(fn: (status: SignalStatus, detail?: string) => void): () => void;
}

/** What Wire captures: the browser's screen/tab picker, or the guest's display canvas. */
export type CaptureMode = "screen" | "display";

/** Valid room ids: URL-safe, 1 to 64 characters (the host makes 12 hex). */
export const ROOM_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const isValidRoom = (s: string | null | undefined): s is string => !!s && ROOM_RE.test(s);

/** Random lowercase hex id of `bytes` bytes (default 6 bytes: 12 characters). */
export function randomId(bytes = 6): string {
	const buf = new Uint8Array(bytes);
	crypto.getRandomValues(buf);
	let out = "";
	for (const b of buf) out += b.toString(16).padStart(2, "0");
	return out;
}

/** A fresh room id: 12 hex characters. */
export const newRoomId = (): string => randomId(6);

/** Public STUN servers for NAT traversal; media flows peer to peer. */
export const RTC_CONFIG: RTCConfiguration = {
	iceServers: [
		{ urls: "stun:stun.l.google.com:19302" },
		{ urls: "stun:stun.cloudflare.com:3478" },
	],
};

/** Check an incoming SDP offer/answer (and its type when given). */
export function isSessionDescription(data: unknown, type?: "offer" | "answer"): data is RTCSessionDescriptionInit {
	if (!data || typeof data !== "object") return false;
	const d = data as { type?: unknown; sdp?: unknown };
	if (typeof d.sdp !== "string") return false;
	return type ? d.type === type : d.type === "offer" || d.type === "answer";
}

/** Check an incoming trickled ICE candidate. */
export function isIceCandidateInit(data: unknown): data is RTCIceCandidateInit {
	if (!data || typeof data !== "object") return false;
	const d = data as { candidate?: unknown; sdpMid?: unknown; sdpMLineIndex?: unknown };
	if (typeof d.candidate !== "string") return false;
	if (d.sdpMid !== undefined && d.sdpMid !== null && typeof d.sdpMid !== "string") return false;
	if (d.sdpMLineIndex !== undefined && d.sdpMLineIndex !== null && typeof d.sdpMLineIndex !== "number") return false;
	return true;
}

// ---- remote control ---------------------------------------------------------
// Remote control runs over a reliable, ordered WebRTC DataChannel labelled
// "wire-control" on the same RTCPeerConnection as the video. The host shares
// control among any number of viewers: viewers request it, the host approves
// or denies each request (or revokes control later), and while granted a
// viewer sends guest input events alongside the host and other controllers.

/** The guest's input devices (evdev) currently open, as reported to viewers. */
export interface RemoteInputState {
	keyboard: boolean;
	/** The relative mouse. */
	mouse: boolean;
	/** The absolute pointer (tablet). */
	tablet: boolean;
}

/** Where a viewer's remote-control request stands. */
export type ViewerControlPhase = "none" | "requesting" | "granted" | "denied" | "revoked";

/** A viewer's remote-control state. */
export interface ViewerControlState {
	phase: ViewerControlPhase;
	message?: string;
}

/** The host's shared remote-control state: pending requests and controllers. */
export interface HostControlState {
	/** Viewer ids awaiting the host's decision. */
	pending: string[];
	/** Viewer ids currently allowed to control the display (shared). */
	controllers: string[];
}

/** The DataChannel label remote control uses. */
export const WIRE_CONTROL_CHANNEL = "wire-control";

/** Optional keyboard details alongside a physical key code (for terminal fallback). */
export interface WireKeyModifiers {
	/** KeyboardEvent.key: the layout's character or special key name. */
	key?: string;
	ctrl?: boolean;
	alt?: boolean;
	shift?: boolean;
	meta?: boolean;
	repeat?: boolean;
}

/** A message a viewer sends to the host over the control channel. */
export type ViewerControlMessage =
	| { type: "control-request" }
	| { type: "control-release" }
	| ({ type: "input-key"; code: string; down: boolean } & WireKeyModifiers)
	| { type: "input-pointer"; x: number; y: number }
	| { type: "input-move"; dx: number; dy: number }
	| { type: "input-button"; button: number; down: boolean }
	| { type: "input-wheel"; delta: number };

/** A message the host sends to a viewer over the control channel. */
export type HostControlMessage =
	| { type: "control-granted" }
	| { type: "control-denied"; reason?: string }
	| { type: "control-revoked"; reason?: string }
	| ({ type: "input-state" } & RemoteInputState);

// ---- terminal access --------------------------------------------------------
// Terminal access runs over a second reliable, ordered WebRTC DataChannel
// labelled "wire-terminal" on the same RTCPeerConnection. The host grants it
// to one viewer at a time, independent of remote control. On the channel,
// binary messages are raw pty output from host to viewer; string messages are
// JSON control and input (the types below).

/** The DataChannel label terminal access uses. */
export const WIRE_TERMINAL_CHANNEL = "wire-terminal";

/** Where a viewer's terminal request stands. */
export type ViewerTerminalPhase = "none" | "requesting" | "granted" | "denied" | "revoked" | "ended" | "error";

/** A viewer's terminal state. */
export interface ViewerTerminalState {
	phase: ViewerTerminalPhase;
	message?: string;
	/** The pty's initial size once granted. */
	cols?: number;
	rows?: number;
}

/** The host's terminal state: one pending request and one active terminal viewer. */
export interface HostTerminalState {
	/** Viewer id awaiting the host's decision, or null. */
	pending: string | null;
	/** Viewer id with the active terminal, or null. */
	active: string | null;
}

/** A message a viewer sends to the host over the terminal channel. */
export type ViewerTerminalMessage =
	| { type: "terminal-request" }
	| { type: "terminal-release" }
	| { type: "terminal-input"; data: string }
	| { type: "terminal-resize"; cols: number; rows: number };

/** A message the host sends to a viewer over the terminal channel. */
export type HostTerminalMessage =
	| { type: "terminal-granted"; cols: number; rows: number }
	| { type: "terminal-denied"; reason?: string }
	| { type: "terminal-revoked"; reason?: string }
	| { type: "terminal-ended"; message?: string; code?: number | null; signal?: number | null }
	| { type: "terminal-error"; message: string };
