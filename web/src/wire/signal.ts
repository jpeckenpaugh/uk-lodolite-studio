// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
// Wire's signaling transport (types.ts WireSignal, host.ts, viewer.ts).
//
// A configured signal URL (the build's __KW_WIRE__, or the runtime
// ?wireSignal=<url> override for local Worker testing) selects a WebSocket:
// ws:// or wss://, or a relative path resolved against the page (http(s)
// becomes ws(s)); trailing slashes are dropped, then ?room=<room>&id=<id>
// is appended. Without a URL the room is a BroadcastChannel named
// `kw-wire:<room>`, which works for tabs of this browser and local testing.
//
// Both transports speak the JSON WireMessage protocol: clients ignore their
// own messages, targeted messages only when to === myId, untargeted ones are
// broadcasts. Messages are validated before delivery.
import type { SignalKind, SignalStatus, WireKind, WireMessage, WireSignal } from "./types.ts";

const KINDS: readonly WireKind[] = ["hello", "offer", "answer", "ice", "bye"];

/** The configured signal URL: ?wireSignal=<url> overrides the build's __KW_WIRE__. */
export function configuredSignalUrl(): string | null {
	try {
		const q = new URLSearchParams(location.search).get("wireSignal");
		if (q && q.trim()) return q.trim();
	} catch { /* no location (tests) */ }
	const built = typeof __KW_WIRE__ === "string" ? __KW_WIRE__.trim() : "";
	return built || null;
}

/**
 * Normalize a signal base URL: ws/wss or relative (resolved against the
 * page). Null when unset; throws for unsupported schemes.
 */
export function resolveSignalUrl(raw: string | null | undefined): string | null {
	const s = (raw ?? "").trim();
	if (!s) return null;
	let url: URL;
	if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(s)) {
		if (!/^wss?:/i.test(s)) throw new Error(`Unsupported Wire signal URL "${s}" (use ws://, wss://, or a relative path)`);
		url = new URL(s);
	} else {
		url = new URL(s, location.href);
		if (url.protocol === "http:") url.protocol = "ws:";
		else if (url.protocol === "https:") url.protocol = "wss:";
		else throw new Error(`Unsupported Wire signal URL "${s}" (use ws://, wss://, or a relative path)`);
	}
	url.pathname = url.pathname.replace(/\/+$/, "") || "/";
	url.hash = "";
	return url.toString();
}

/** Which transport a configured URL selects. */
export function signalKind(raw: string | null | undefined = configuredSignalUrl()): SignalKind {
	return resolveSignalUrl(raw) ? "websocket" : "broadcast";
}

function parseMessage(raw: unknown): WireMessage | null {
	if (!raw || typeof raw !== "object") return null;
	const m = raw as { from?: unknown; to?: unknown; kind?: unknown; data?: unknown };
	if (typeof m.from !== "string" || !m.from) return null;
	if (typeof m.kind !== "string" || !KINDS.includes(m.kind as WireKind)) return null;
	if (m.to !== undefined && typeof m.to !== "string") return null;
	const msg: WireMessage = { from: m.from, kind: m.kind as WireKind };
	if (typeof m.to === "string") msg.to = m.to;
	if ("data" in m) msg.data = m.data;
	return msg;
}

interface SignalCore {
	signal: WireSignal;
	receive(raw: unknown): void;
	setStatus(status: SignalStatus, detail?: string): void;
	isClosed(): boolean;
}

interface SignalHooks {
	post(msg: WireMessage): void;
	shutdown(): void;
}

/** Shared listener/filtering logic over a transport's post and shutdown. */
function makeSignal(id: string, kind: SignalKind, hooks: SignalHooks): SignalCore {
	let status: SignalStatus = kind === "broadcast" ? "open" : "connecting";
	let detail: string | undefined;
	let closed = false;
	const messageHandlers = new Set<(msg: WireMessage) => void>();
	const statusHandlers = new Set<(status: SignalStatus, detail?: string) => void>();

	const receive = (raw: unknown): void => {
		if (closed) return;
		const msg = parseMessage(raw);
		if (!msg) return;
		if (msg.from === id) return; // ignore our own messages
		if (msg.to !== undefined && msg.to !== id) return; // targeted at another client
		for (const fn of [...messageHandlers]) {
			try { fn(msg); } catch (e) { console.error("[wire] message handler failed", e); }
		}
	};

	const setStatus = (next: SignalStatus, why?: string): void => {
		if (status === next && detail === why) return;
		status = next;
		detail = why;
		for (const fn of [...statusHandlers]) {
			try { fn(next, why); } catch (e) { console.error("[wire] status handler failed", e); }
		}
	};

	const signal: WireSignal = {
		id,
		kind,
		get status() { return status; },
		send(msg) {
			if (closed) return;
			const out = msg.from === id ? msg : { ...msg, from: id };
			try { hooks.post(out); } catch (e) { console.error("[wire] send failed", e); }
		},
		close() {
			if (closed) return;
			closed = true;
			try { hooks.shutdown(); } catch { /* already gone */ }
			setStatus("closed");
		},
		onMessage(fn) {
			messageHandlers.add(fn);
			return () => { messageHandlers.delete(fn); };
		},
		onStatus(fn) {
			statusHandlers.add(fn);
			try { fn(status, detail); } catch (e) { console.error("[wire] status handler failed", e); }
			return () => { statusHandlers.delete(fn); };
		},
	};
	return { signal, receive, setStatus, isClosed: () => closed };
}

function websocketSignal(room: string, id: string, baseUrl: string): WireSignal {
	if (typeof WebSocket === "undefined") throw new Error("WebSocket is not available in this browser");
	const url = new URL(baseUrl);
	url.searchParams.set("room", room);
	url.searchParams.set("id", id);
	let ws: WebSocket;
	try {
		ws = new WebSocket(url.toString());
	} catch (e) {
		throw new Error(`Could not open the Wire signal socket: ${(e as Error).message}`);
	}
	let queue: WireMessage[] = [];
	let opened = false;
	const core = makeSignal(id, "websocket", {
		post(msg) {
			if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
			else if (!opened && ws.readyState === WebSocket.CONNECTING) {
				if (queue.length < 64) queue.push(msg);
			}
		},
		shutdown() {
			queue = [];
			try { ws.close(); } catch { /* already closed */ }
		},
	});
	ws.onopen = () => {
		opened = true;
		core.setStatus("open");
		const queued = queue;
		queue = [];
		for (const msg of queued) {
			try { ws.send(JSON.stringify(msg)); } catch { /* closed meanwhile */ }
		}
	};
	ws.onmessage = (ev) => {
		if (typeof ev.data !== "string") return;
		try { core.receive(JSON.parse(ev.data)); } catch { /* ignore malformed JSON */ }
	};
	ws.onerror = () => {
		if (!core.isClosed()) core.setStatus("error", "WebSocket error");
	};
	ws.onclose = (ev) => {
		if (!core.isClosed()) core.setStatus("closed", ev.reason || undefined);
	};
	return core.signal;
}

function broadcastSignal(room: string, id: string): WireSignal {
	if (typeof BroadcastChannel === "undefined") {
		throw new Error("BroadcastChannel is not available in this browser; configure a Wire signal server with KW_WIRE");
	}
	const bc = new BroadcastChannel(`kw-wire:${room}`);
	const core = makeSignal(id, "broadcast", {
		post(msg) { bc.postMessage(msg); },
		shutdown() { try { bc.close(); } catch { /* already closed */ } },
	});
	bc.onmessage = (ev) => { core.receive(ev.data); };
	bc.onmessageerror = () => { /* unreadable message: ignore */ };
	return core.signal;
}

/** Open a room relay for `room` as client `id`: WebSocket when a signal URL is configured, else BroadcastChannel. */
export function createSignal(room: string, id: string, raw: string | null | undefined = configuredSignalUrl()): WireSignal {
	const base = resolveSignalUrl(raw);
	return base ? websocketSignal(room, id, base) : broadcastSignal(room, id);
}
