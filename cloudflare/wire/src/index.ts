// SPDX-License-Identifier: MIT
// Copyright 2026 the unkernel contributors
// Wire signaling relay on Cloudflare Workers for wire.lodolite.studio.
//
// Wire shares a session across browsers with a WebRTC mesh. This Worker only
// relays the JSON signaling messages; media stays peer-to-peer:
//   { from: string, to?: string, kind: "hello"|"offer"|"answer"|"ice"|"bye", data?: unknown }
// Clients connect to wss://wire.lodolite.studio/?room=<room>&id=<id>. Each room
// is a Durable Object (WireRoom) that maps peer ids to sockets: a message with
// `to` goes only to that peer, otherwise it is broadcast to the other peers in
// the room. The server sets `from` to the sender's id and preserves `to`,
// `kind` and `data`.
//
// Non-WebSocket requests get 426, disallowed Origins 403, and missing or
// invalid room/id 400. Malformed or oversized messages are ignored.
import { DurableObject } from "cloudflare:workers";

const ROOM_ID = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_MESSAGE = 256 * 1024;
const KINDS = new Set(["hello", "offer", "answer", "ice", "bye"]);

interface Env {
	ALLOWED_ORIGINS?: string;
	WIRE_ROOM: DurableObjectNamespace<WireRoom>;
}

function originAllowed(request: Request, env: Env): boolean {
	const allow = (env.ALLOWED_ORIGINS ?? "")
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean);
	if (!allow.length || allow.includes("*")) return true;
	const origin = request.headers.get("Origin");
	if (!origin) return true; // non-browser clients (Node CLI, tests)
	return allow.includes(origin);
}

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		const url = new URL(request.url);
		if (url.pathname !== "/" && url.pathname !== "") {
			return new Response("lodolite wire\n", { status: 404 });
		}
		if ((request.headers.get("Upgrade") ?? "").toLowerCase() !== "websocket") {
			return new Response("WebSocket endpoint\n", { status: 426, headers: { Upgrade: "websocket" } });
		}
		if (!originAllowed(request, env)) {
			return new Response("origin not allowed\n", { status: 403 });
		}
		const room = url.searchParams.get("room") ?? "";
		const id = url.searchParams.get("id") ?? "";
		if (!ROOM_ID.test(room) || !ROOM_ID.test(id)) {
			return new Response("invalid room or id\n", { status: 400 });
		}

		const stub = env.WIRE_ROOM.get(env.WIRE_ROOM.idFromName(room));
		return stub.fetch(request);
	},
} satisfies ExportedHandler<Env>;

export class WireRoom extends DurableObject<Env> {
	private readonly sockets = new Map<string, WebSocket>();

	/** Decode a WebSocket message (string, ArrayBuffer, view or Blob) and enforce the size cap. */
	private async decode(data: unknown): Promise<string | null> {
		if (typeof data === "string") return data.length > MAX_MESSAGE ? null : data;
		if (data instanceof ArrayBuffer) {
			if (data.byteLength > MAX_MESSAGE) return null;
			return new TextDecoder().decode(data);
		}
		if (ArrayBuffer.isView(data)) {
			if (data.byteLength > MAX_MESSAGE) return null;
			return new TextDecoder().decode(data);
		}
		if (typeof Blob !== "undefined" && data instanceof Blob) {
			if (data.size > MAX_MESSAGE) return null;
			return await data.text();
		}
		return null;
	}

	private drop(id: string, ws: WebSocket): void {
		if (this.sockets.get(id) === ws) this.sockets.delete(id);
		try {
			ws.close(1011);
		} catch {
			/* already closed */
		}
	}

	private async handleMessage(from: string, text: string): Promise<void> {
		let parsed: unknown;
		try {
			parsed = JSON.parse(text);
		} catch {
			return;
		}
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
		const msg = parsed as Record<string, unknown>;
		if (typeof msg.kind !== "string" || !KINDS.has(msg.kind)) return;
		if (msg.to !== undefined && (typeof msg.to !== "string" || !ROOM_ID.test(msg.to))) return;

		// Override any client-supplied `from`; preserve `to`, `kind` and `data`.
		const out: Record<string, unknown> = { from, kind: msg.kind };
		if (msg.to !== undefined) out.to = msg.to;
		if ("data" in msg) out.data = msg.data;
		let payload: string;
		try {
			payload = JSON.stringify(out);
		} catch {
			return;
		}

		if (typeof msg.to === "string") {
			const target = this.sockets.get(msg.to);
			if (!target) return;
			try {
				target.send(payload);
			} catch {
				this.drop(msg.to, target);
			}
			return;
		}
		for (const [peer, ws] of [...this.sockets]) {
			if (peer === from) continue;
			try {
				ws.send(payload);
			} catch {
				this.drop(peer, ws);
			}
		}
	}

	async fetch(request: Request): Promise<Response> {
		if ((request.headers.get("Upgrade") ?? "").toLowerCase() !== "websocket") {
			return new Response("WebSocket endpoint\n", { status: 426, headers: { Upgrade: "websocket" } });
		}
		const url = new URL(request.url);
		const room = url.searchParams.get("room") ?? "";
		const id = url.searchParams.get("id") ?? "";
		if (!ROOM_ID.test(room) || !ROOM_ID.test(id)) {
			return new Response("invalid room or id\n", { status: 400 });
		}

		const pair = new WebSocketPair();
		const client = pair[0];
		const server = pair[1];
		server.accept();

		const previous = this.sockets.get(id);
		if (previous) {
			// A reconnecting peer replaces its old socket; the close handler
			// checks identity before deleting so it leaves the new one alone.
			this.sockets.delete(id);
			try {
				previous.close(4000, "replaced");
			} catch {
				/* already closed */
			}
		}
		this.sockets.set(id, server);

		server.addEventListener("message", (event) => {
			void this.decode(event.data)
				.then((text) => {
					if (text !== null && this.sockets.get(id) === server) {
						return this.handleMessage(id, text);
					}
				})
				.catch(() => {});
		});

		const cleanup = (): void => {
			if (this.sockets.get(id) === server) this.sockets.delete(id);
		};
		server.addEventListener("close", cleanup);
		server.addEventListener("error", cleanup);

		return new Response(null, { status: 101, webSocket: client });
	}
}
