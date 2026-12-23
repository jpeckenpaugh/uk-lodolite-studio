// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
// The host dashboard (?host=2, ?host=3, ...; entry.ts routes here without
// booting a kernel on this page): N (1 to 4, default 3) independent RubyOS
// instances in one tab, each in an iframe (same origin) launched with
// ?wirehost=1 so it auto-shares its guest display over Wire as soon as its
// display opens. Each instance runs its own kernel, desktop and Wire room.
//
// This page is the control surface: per room it shows the room code, a QR
// code of the share link, the share link with Copy, viewer/player counts,
// pending player requests (Allow / Deny) and the current players (Revoke /
// Revoke all). It never boots a guest itself.
//
// The iframe URLs copy every query parameter of this page except the ones
// that select this dashboard or a prior boot (host, wire, wirehost, boot,
// choose, data, datasize, autosuspend, instance), then set boot=1,
// wirehost=1, data=0, autosuspend=0; distro defaults to rubyos, and kernel
// defaults to the catalog entry that has a rubyos image (preferring 4.19 or
// the entry whose default distro is rubyos). wisp, wireSignal, mem, cpus,
// jit, display, sound and the rest pass through.
//
// Each instance (wire/auto.ts) posts { type: "kw-wire", host: HostSnapshot }
// to its parent on every snapshot change and answers a { type: "kw-wire-ping" }
// with the current snapshot; on iframe load this page sends the ping. Commands
// go back with { type: "kw-wire-cmd", cmd, viewerId } to the iframe's window
// (same origin). Focusing a room hides the others by CSS only: their iframes
// stay mounted and their VMs and rooms keep running.
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { kernelCatalog } from "virtual:unkernel-kernel";
import { CheckIcon, CopyIcon } from "./components/icons.tsx";
import { QrCode } from "./components/QrCode.tsx";
import type { HostSnapshot } from "./wire/host.ts";

type Cmd = "approveControl" | "denyControl" | "revokeControl";

/** Query parameters not copied into an instance's iframe URL. */
const DROP_PARAMS = ["host", "wire", "wirehost", "boot", "choose", "data", "datasize", "autosuspend", "instance"] as const;

const PILL = "inline-flex flex-none items-center gap-1.5 rounded-full border border-line bg-bg px-2 py-0.5 text-[11.5px] text-muted";

/** The number of instances from ?host (empty/default 3, 1 to 4). */
function parseHostCount(): number {
	const v = new URLSearchParams(location.search).get("host");
	if (v === null || v === "") return 3;
	return /^[1-4]$/.test(v) ? Number(v) : 3;
}

/** Short viewer id for the dashboard: the first 8 characters. */
const shortId = (id: string): string => (id.length > 8 ? id.slice(0, 8) : id);

/**
 * The URL one instance's iframe loads: every parameter of this page except
 * the dashboard's own and per-boot ones, plus boot=1, wirehost=1, data=0,
 * autosuspend=0, and defaults for distro (rubyos) and kernel (a catalog entry
 * with RubyOS, preferring 4.19 or the rubyos default).
 */
function instanceUrl(): string {
	const p = new URLSearchParams(location.search);
	for (const k of DROP_PARAMS) p.delete(k);
	p.set("boot", "1");
	p.set("wirehost", "1");
	p.set("data", "0");
	p.set("autosuspend", "0");
	if (!p.has("distro")) p.set("distro", "rubyos");
	if (!p.has("kernel") && kernelCatalog.length) {
		const ruby = kernelCatalog.filter((k) => k.distros.some((d) => d.name === "rubyos"));
		const pick =
			ruby.find((k) => /4\.19/.test(`${k.id} ${k.label} ${k.note}`)) ??
			ruby.find((k) => k.defaultDistro === "rubyos") ??
			ruby[0];
		if (pick) p.set("kernel", pick.id);
	}
	return `${location.pathname}?${p.toString()}`;
}

/** Validate a snapshot posted by an iframe and coerce the fields the dashboard uses. */
function coerceHost(v: unknown): HostSnapshot | null {
	if (!v || typeof v !== "object") return null;
	const h = v as Record<string, unknown>;
	if (typeof h.room !== "string" || typeof h.shareUrl !== "string") return null;
	const strings = (x: unknown): string[] => (Array.isArray(x) ? x.filter((s): s is string => typeof s === "string") : []);
	const obj = (x: unknown): Record<string, unknown> => (x && typeof x === "object" ? (x as Record<string, unknown>) : {});
	const strOrNull = (x: unknown): string | null => (typeof x === "string" ? x : null);
	const ctrl = obj(h.control);
	const term = obj(h.terminal);
	return {
		room: h.room,
		shareUrl: h.shareUrl,
		mode: h.mode === "screen" ? "screen" : "display",
		id: typeof h.id === "string" ? h.id : "",
		signalKind: h.signalKind === "websocket" ? "websocket" : "broadcast",
		viewers: typeof h.viewers === "number" ? h.viewers : 0,
		connected: typeof h.connected === "number" ? h.connected : 0,
		status: typeof h.status === "string" ? h.status : "",
		control: { pending: strings(ctrl.pending), controllers: strings(ctrl.controllers) },
		terminal: { pending: strOrNull(term.pending), active: strOrNull(term.active) },
	};
}

function HostDashboard() {
	const [n] = useState(parseHostCount);
	const [url] = useState(instanceUrl);
	const [snaps, setSnaps] = useState<Array<HostSnapshot | null>>(() => Array(n).fill(null));
	const [errors, setErrors] = useState<Array<string | null>>(() => Array(n).fill(null));
	const [focus, setFocus] = useState<number | null>(null);
	const [copied, setCopied] = useState<number | null>(null);
	const [copyNotes, setCopyNotes] = useState<Array<string | null>>(() => Array(n).fill(null));
	const iframes = useRef<Array<HTMLIFrameElement | null>>([]);
	const linkInputs = useRef<Array<HTMLInputElement | null>>([]);
	const copyTimers = useRef<Array<ReturnType<typeof setTimeout> | null>>([]);

	// The parent side of the iframe protocol (wire/auto.ts).
	useEffect(() => {
		const onMessage = (ev: MessageEvent): void => {
			const d: unknown = ev.data;
			if (!d || typeof d !== "object" || (d as { type?: unknown }).type !== "kw-wire") return;
			const idx = iframes.current.findIndex((el) => el !== null && el.contentWindow === ev.source);
			if (idx < 0) return;
			const host = coerceHost((d as { host?: unknown }).host);
			setSnaps((prev) => {
				const next = prev.slice();
				next[idx] = host;
				return next;
			});
		};
		window.addEventListener("message", onMessage);
		return () => window.removeEventListener("message", onMessage);
	}, []);

	useEffect(() => () => {
		for (const t of copyTimers.current) if (t !== null) clearTimeout(t);
	}, []);

	const targetOrigin = location.origin === "null" ? "*" : location.origin;

	const sendCmd = (i: number, cmd: Cmd, viewerId?: string): void => {
		const win = iframes.current[i]?.contentWindow;
		if (!win) return;
		win.postMessage({ type: "kw-wire-cmd", cmd, ...(viewerId !== undefined ? { viewerId } : {}) }, targetOrigin);
	};

	const handleLoad = (i: number): void => {
		setErrors((prev) => {
			if (prev[i] === null) return prev;
			const next = prev.slice();
			next[i] = null;
			return next;
		});
		// A fresh document starts with no session: forget the old snapshot.
		setSnaps((prev) => (prev[i] === null ? prev : prev.map((s, j) => (j === i ? null : s))));
		const win = iframes.current[i]?.contentWindow;
		if (win) win.postMessage({ type: "kw-wire-ping" }, targetOrigin);
	};

	const handleError = (i: number): void => {
		setErrors((prev) => {
			const next = prev.slice();
			next[i] = "RubyOS failed to load in this room. Check the browser console, or reload this page.";
			return next;
		});
	};

	async function copyLink(i: number): Promise<void> {
		const text = snaps[i]?.shareUrl;
		if (!text) return;
		setCopyNotes((prev) => prev.map((x, j) => (j === i ? null : x)));
		let ok = false;
		try {
			if (navigator.clipboard?.writeText) {
				await navigator.clipboard.writeText(text);
				ok = true;
			}
		} catch {
			ok = false;
		}
		if (!ok) {
			const input = linkInputs.current[i];
			if (input) {
				try {
					input.focus();
					input.select();
					input.setSelectionRange(0, text.length);
					ok = document.execCommand("copy");
				} catch {
					ok = false;
				}
			}
		}
		if (ok) {
			setCopied(i);
			const t = copyTimers.current[i];
			if (t !== null && t !== undefined) clearTimeout(t);
			copyTimers.current[i] = setTimeout(() => setCopied((c) => (c === i ? null : c)), 1800);
		} else {
			linkInputs.current[i]?.focus();
			linkInputs.current[i]?.select();
			setCopyNotes((prev) => prev.map((x, j) => (j === i ? "The link is selected: press Ctrl+C or ⌘C to copy it." : x)));
		}
	}

	const focused = focus !== null;
	const gridClass = n === 1 ? "grid grid-cols-1 gap-3" : "grid grid-cols-1 gap-3 md:grid-cols-2";

	return (
		<div className="fixed inset-0 flex flex-col bg-bg font-sans text-fg">
			<header className="flex flex-none items-center gap-3 border-b border-line bg-surface px-3 py-2 sm:px-4">
				<div className="min-w-0 flex-1">
					<h1 className="text-[14px] font-semibold leading-tight tracking-tight">RubyOS Host</h1>
					<p className="truncate text-[11.5px] text-muted">
						{n} {n === 1 ? "room" : "rooms"} · Scan a room's QR code to join on a phone; approve players to let them move.
					</p>
				</div>
				{focused && (
					<button type="button" className="btn btn-sm flex-none" onClick={() => setFocus(null)}>Show all rooms</button>
				)}
			</header>

			<main className={focused ? "min-h-0 flex-1" : "min-h-0 flex-1 overflow-y-auto p-3"}>
				<div className={focused ? "h-full" : gridClass}>
					{Array.from({ length: n }, (_, i) => {
						const snap = snaps[i];
						const error = errors[i];
						const players = snap ? snap.control.controllers.length : 0;
						const spectators = snap ? Math.max(0, snap.connected - players) : 0;
						const active = snap != null && snap.connected > 0;
						const statusText = !snap
							? "Starting RubyOS…"
							: active
								? "Sharing live"
								: snap.status || "Waiting for viewers…";
						const tileClass = `flex flex-col overflow-hidden rounded-lg border border-line bg-bg ${focused ? (focus === i ? "h-full" : "hidden") : `min-h-[45vh] ${n === 3 && i === 2 ? "md:col-span-2" : ""}`}`;
						return (
							<section key={i} className={tileClass} aria-label={`Room ${i + 1}`}>
								<div className="flex flex-none flex-wrap items-center gap-x-2 gap-y-1 border-b border-line bg-surface px-2.5 py-2">
									<div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
										<span className="text-[12.5px] font-semibold whitespace-nowrap">Room {i + 1}</span>
										{snap && (
											<code className="font-mono text-[11.5px] text-muted" title={snap.room}>{snap.room}</code>
										)}
										<span className={PILL} role="status" aria-live="polite" title={snap?.status ?? undefined}>
											<span aria-hidden="true" className={`h-1.5 w-1.5 flex-none rounded-full ${!snap ? "bg-warn animate-pulse" : active ? "bg-ok" : error ? "bg-err" : "bg-warn"}`} />
											<span className="max-w-[220px] truncate">{statusText}</span>
										</span>
										{snap && (
											<span className="text-[11.5px] whitespace-nowrap text-muted">
												{snap.connected}/{snap.viewers} connected · {players} {players === 1 ? "player" : "players"} · {spectators} {spectators === 1 ? "spectator" : "spectators"}
											</span>
										)}
									</div>
									<div className="flex flex-none items-center gap-1.5">
										<button type="button" className="btn btn-sm flex-none" disabled={!snap} onClick={() => void copyLink(i)}>
											{copied === i ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
											{copied === i ? "Copied" : "Copy link"}
										</button>
										<button type="button" className="btn btn-sm flex-none" onClick={() => setFocus(focus === i ? null : i)}>
											{focus === i ? "Show all" : "Expand"}
										</button>
									</div>
								</div>

								{snap && (
									<div className="flex flex-none items-start gap-3 border-b border-line bg-bg px-2.5 py-2">
										<div className="flex-none overflow-hidden rounded-md bg-white p-1">
											<QrCode value={snap.shareUrl} size={110} title={`Room ${i + 1} join QR code`} />
										</div>
										<div className="flex min-w-0 flex-1 flex-col gap-1.5">
											<div className="text-[11.5px] text-muted">Scan to watch or play on a phone</div>
											<div className="flex min-w-0 items-center gap-2">
												<input
													ref={(el) => { linkInputs.current[i] = el; }}
													type="text" readOnly value={snap.shareUrl}
													onFocus={(e) => e.currentTarget.select()}
													aria-label={`Room ${i + 1} share link`}
													className="field h-7 min-w-0 flex-1 px-2 text-[11.5px]"
												/>
												<button type="button" className="btn btn-sm h-7 flex-none" onClick={() => void copyLink(i)}>
													{copied === i ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
													{copied === i ? "Copied" : "Copy"}
												</button>
											</div>
											<div className="text-[11px] text-faint">
												Room code <code className="font-mono text-fg">{snap.room}</code> · {snap.mode === "screen" ? "Screen or tab" : "Guest display"}
												{snap.signalKind === "broadcast" && " · same-browser only (no signal server)"}
											</div>
											{copyNotes[i] && <p className="text-[11px] text-warn">{copyNotes[i]}</p>}
										</div>
									</div>
								)}

								{snap && (snap.control.pending.length > 0 || snap.control.controllers.length > 0) && (
									<div className="flex flex-none flex-col gap-1.5 border-b border-line bg-surface px-2.5 py-2">
										{snap.control.pending.map((id) => (
											<div key={`p-${id}`} className="flex flex-wrap items-center gap-2 rounded-md border border-warn/30 bg-warn/8 px-2 py-1.5">
												<span className="min-w-0 flex-1 text-[12px]">
													Viewer <code className="font-mono" title={id}>{shortId(id)}</code> wants to play
												</span>
												<button type="button" className="btn btn-primary btn-sm flex-none" onClick={() => sendCmd(i, "approveControl", id)}>Allow</button>
												<button type="button" className="btn btn-sm flex-none" onClick={() => sendCmd(i, "denyControl", id)}>Deny</button>
											</div>
										))}
										{snap.control.controllers.length > 0 && (
											<div className="flex flex-wrap items-center gap-1.5">
												<span className="text-[11px] tracking-wide text-faint uppercase">Players</span>
												{snap.control.controllers.map((id) => (
													<span key={`c-${id}`} className="inline-flex items-center gap-1.5 rounded-full border border-ok/35 bg-ok/10 py-0.5 pr-1 pl-2 text-[11.5px]">
														<code className="font-mono" title={id}>{shortId(id)}</code>
														<button type="button" className="btn btn-sm h-5 rounded px-1.5 text-[11px]" onClick={() => sendCmd(i, "revokeControl", id)}>Revoke</button>
													</span>
												))}
												<button type="button" className="btn btn-danger btn-sm ml-auto" onClick={() => sendCmd(i, "revokeControl")}>Revoke all</button>
											</div>
										)}
									</div>
								)}

								<div className="relative min-h-0 flex-1 bg-black">
									<iframe
										ref={(el) => { iframes.current[i] = el; }}
										src={url}
										title={`RubyOS Room ${i + 1}`}
										allow="clipboard-write; fullscreen; autoplay"
										className="absolute inset-0 h-full w-full border-0 bg-black"
										onLoad={() => handleLoad(i)}
										onError={() => handleError(i)}
									/>
									{error && (
										<div role="alert" className="pointer-events-none absolute inset-x-0 bottom-0 z-10 border-t border-err/30 bg-bg/90 px-3 py-2 text-[12px] text-err">
											{error}
										</div>
									)}
								</div>
							</section>
						);
					})}
				</div>
			</main>
		</div>
	);
}

/** Mount the host dashboard into #root, replacing the page's splash. */
export function startHostDashboard(): void {
	const kw = (window as unknown as { KW?: { started?: boolean; ui?: unknown } }).KW;
	if (kw) {
		kw.started = true;
		if (!kw.ui) kw.ui = { onError() {} };
	}
	document.documentElement.setAttribute("data-theme", "dark");
	document.title = "RubyOS Host";
	const rootEl = document.getElementById("root");
	if (!rootEl) return;
	rootEl.replaceChildren();
	createRoot(rootEl).render(<HostDashboard />);
}
