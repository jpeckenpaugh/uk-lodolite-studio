// Wisp v1 server on Cloudflare Workers for wisp.lodolite.studio.
//
// The page's wispBackend() multiplexes the guest's TCP connections over one
// WebSocket. Frames are [type u8][stream id u32 LE][payload]:
//   0x01 CONNECT   type u8 (1 = TCP, 2 = UDP), port u16 LE, hostname
//   0x02 DATA      bytes
//   0x03 CONTINUE  remaining packet credit u32 LE (server -> client)
//   0x04 CLOSE     reason u8
// The server opens with CONTINUE on stream 0 (the per-stream credit).
//
// Cloudflare Workers' TCP sockets (cloudflare:sockets) are TCP only, so UDP
// CONNECTs are refused with 0x48 (blocked by the proxy), matching the
// project's Wisp server. Outbound TCP is proxied byte-for-byte; TLS stays
// end-to-end in the guest.

import { connect } from "cloudflare:sockets";

interface Env {
	ALLOWED_ORIGINS?: string;
}

const TYPE_CONNECT = 0x01;
const TYPE_DATA = 0x02;
const TYPE_CONTINUE = 0x03;
const TYPE_CLOSE = 0x04;

const CLOSE_UNSPECIFIED = 0x01;
const CLOSE_NORMAL = 0x02;
const CLOSE_NETWORK = 0x03;
const CLOSE_INVALID_INFO = 0x41;
const CLOSE_REFUSED = 0x44;
const CLOSE_BLOCKED = 0x48;

const KIND_TCP = 0x01;

/** Packets the client may have in flight per stream; sent on stream 0 and refreshed after each write. */
const CREDIT = 64;
const MAX_PACKET = 64 * 1024;

interface Stream {
	socket: ReturnType<typeof connect>;
	writer: WritableStreamDefaultWriter<Uint8Array>;
	closed: boolean;
}

function frame(type: number, id: number, payload?: Uint8Array): Uint8Array<ArrayBuffer> {
	const b = new Uint8Array(5 + (payload?.length ?? 0));
	b[0] = type;
	new DataView(b.buffer).setUint32(1, id, true);
	if (payload) b.set(payload, 5);
	return b;
}

function continueFrame(id: number, credit: number): Uint8Array<ArrayBuffer> {
	const b = new Uint8Array(9);
	b[0] = TYPE_CONTINUE;
	const dv = new DataView(b.buffer);
	dv.setUint32(1, id, true);
	dv.setUint32(5, credit, true);
	return b;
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

/** Workers deliver binary WebSocket messages as Blob (also accept ArrayBuffer, views and strings). */
async function toBytes(data: unknown): Promise<Uint8Array | null> {
	if (data instanceof ArrayBuffer) return new Uint8Array(data);
	if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
	if (typeof Blob !== "undefined" && data instanceof Blob) return new Uint8Array(await data.arrayBuffer());
	if (typeof data === "string") return new TextEncoder().encode(data);
	return null;
}

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		const url = new URL(request.url);
		if (url.pathname !== "/" && url.pathname !== "") {
			return new Response("lodolite wisp\n", { status: 404 });
		}
		if ((request.headers.get("Upgrade") ?? "").toLowerCase() !== "websocket") {
			return new Response("WebSocket endpoint\n", { status: 426, headers: { Upgrade: "websocket" } });
		}
		if (!originAllowed(request, env)) {
			return new Response("origin not allowed\n", { status: 403 });
		}

		const pair = new WebSocketPair();
		const client = pair[0];
		const server = pair[1];
		server.accept();

		const streams = new Map<number, Stream>();
		// DATA can arrive right after CONNECT, before the TCP socket has opened.
		const pending = new Map<number, Uint8Array[]>();
		let wsOpen = true;

		const send = (type: number, id: number, payload?: Uint8Array): void => {
			if (!wsOpen) return;
			try {
				server.send(frame(type, id, payload));
			} catch {
				/* socket closed between checks */
			}
		};
		const sendContinue = (id: number, credit: number): void => {
			if (!wsOpen) return;
			try {
				server.send(continueFrame(id, credit));
			} catch {
				/* socket closed between checks */
			}
		};
		const close = (id: number, reason: number): void => {
			send(TYPE_CLOSE, id, Uint8Array.of(reason));
		};
		const cleanup = (id: number, st: Stream): void => {
			if (st.closed) return;
			st.closed = true;
			streams.delete(id);
			pending.delete(id);
			st.writer.close().catch(() => {});
			try {
				st.socket.close();
			} catch {
				/* already closed */
			}
		};
		const closeStream = (id: number, st: Stream, reason: number, notify = true): void => {
			if (st.closed) return;
			if (notify) close(id, reason);
			cleanup(id, st);
		};

		const writeData = (id: number, st: Stream, payload: Uint8Array): void => {
			// Write in order, then refresh the client's packet credit. The
			// credit bounds how many DATA packets can queue in the writer.
			void st.writer.write(payload).then(
				() => {
					if (!st.closed) sendContinue(id, CREDIT);
				},
				() => closeStream(id, st, CLOSE_NETWORK),
			);
		};

		const pumpRemote = async (id: number, st: Stream): Promise<void> => {
			const reader = st.socket.readable.getReader();
			try {
				for (;;) {
					const { value, done } = await reader.read();
					if (done) break;
					if (!value || !value.byteLength) continue;
					if (!wsOpen || st.closed) break;
					// Chunk large reads into Wisp-sized DATA frames.
					for (let off = 0; off < value.byteLength; off += MAX_PACKET) {
						server.send(frame(TYPE_DATA, id, value.subarray(off, Math.min(value.byteLength, off + MAX_PACKET))));
					}
				}
				if (!st.closed) {
					close(id, CLOSE_NORMAL);
					cleanup(id, st);
				}
			} catch {
				if (!st.closed) {
					close(id, CLOSE_NETWORK);
					cleanup(id, st);
				}
			} finally {
				try {
					reader.releaseLock();
				} catch {
					/* ignore */
				}
			}
		};

		const openTcp = async (id: number, host: string, port: number): Promise<void> => {
			let socket: ReturnType<typeof connect>;
			try {
				socket = connect({ hostname: host, port });
			} catch {
				pending.delete(id);
				close(id, CLOSE_REFUSED);
				return;
			}
			try {
				await socket.opened;
			} catch {
				pending.delete(id);
				try {
					socket.close();
				} catch {
					/* ignore */
				}
				close(id, CLOSE_REFUSED);
				return;
			}
			if (!wsOpen || streams.has(id)) {
				pending.delete(id);
				try {
					socket.close();
				} catch {
					/* ignore */
				}
				return;
			}
			const st: Stream = { socket, writer: socket.writable.getWriter(), closed: false };
			streams.set(id, st);
			// The client starts with CREDIT from stream 0; refresh it per write below.
			void pumpRemote(id, st);
			const queued = pending.get(id);
			pending.delete(id);
			if (queued) for (const payload of queued) writeData(id, st, payload);
		};

		const handleMessage = async (data: unknown): Promise<void> => {
			const m = await toBytes(data);
			if (!m || m.length < 5) return;
			const dv = new DataView(m.buffer, m.byteOffset, m.byteLength);
			const id = dv.getUint32(1, true);
			switch (m[0]) {
				case TYPE_CONNECT: {
					if (streams.has(id)) {
						close(id, CLOSE_UNSPECIFIED);
						return;
					}
					if (m.length < 9) {
						close(id, CLOSE_INVALID_INFO);
						return;
					}
					const kind = m[5]!;
					const port = dv.getUint16(6, true);
					const host = new TextDecoder().decode(m.subarray(8));
					if (kind !== KIND_TCP) {
						close(id, CLOSE_BLOCKED); // UDP is not available on Workers
						return;
					}
					if (!host || !port) {
						close(id, CLOSE_INVALID_INFO);
						return;
					}
					void openTcp(id, host, port);
					break;
				}
				case TYPE_DATA: {
					const payload = m.slice(5);
					if (!payload.length) return;
					const st = streams.get(id);
					if (!st || st.closed) {
						let q = pending.get(id);
						if (!q) pending.set(id, (q = []));
						if (q.length < 256) q.push(payload);
						return;
					}
					writeData(id, st, payload);
					break;
				}
				case TYPE_CLOSE: {
					const st = streams.get(id);
					if (st) cleanup(id, st);
					break;
				}
				default:
					break;
			}
		};

		// Initial per-stream packet credit (stream 0).
		sendContinue(0, CREDIT);

		// Serialize message handling so Blob decoding and socket writes stay in order.
		let queue = Promise.resolve();
		server.addEventListener("message", (event) => {
			const data = event.data;
			queue = queue.then(() => handleMessage(data)).catch(() => {});
		});

		const shutdown = (): void => {
			wsOpen = false;
			for (const [id, st] of [...streams]) cleanup(id, st);
		};
		server.addEventListener("close", shutdown);
		server.addEventListener("error", shutdown);

		return new Response(null, { status: 101, webSocket: client });
	},
} satisfies ExportedHandler<Env>;
