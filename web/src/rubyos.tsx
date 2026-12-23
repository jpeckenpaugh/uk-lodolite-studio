// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
// RubyOS as an app of the real page desktop: each opened RubyOS window is a
// normal WM window (id rubyos-2, rubyos-3, ...; the main page booting RubyOS
// is RubyOS 1) whose body is a kiosk iframe of this page (?wirehost=1&kiosk=1)
// booting Linux 4.19 + RubyOS on its own guest, Wire room and QR code.
//
// Its launcher app (apps/system/rubyos.ts) has id "rubyos", while the windows
// carry meta.id "rubyos-window" (not a launcher app id): appwindows.ts
// appWindow() finds no window for the pinned tile, so clicking the pinned
// RubyOS tile always launches openRubyOS() and opens another window; each
// window is instead a tile of its own in the real Dock (appWins), named
// "RubyOS N" by windowName() (windowName uses the window title since its
// appId is not another app's).
//
// The iframe URL copies every query parameter of this page except the ones
// that select host mode or a prior boot (host, wire, wirehost, kiosk, boot,
// choose, data, datasize, autosuspend, instance), then sets boot=1,
// wirehost=1, kiosk=1, data=0, autosuspend=0, forces distro=rubyos and picks
// a catalog entry that has a rubyos image (preferring 4.19). The kiosk rules
// (style.css) hide the iframe's own chrome, leaving only its Display.
//
// Wire protocol with the iframe (wire/auto.ts): it posts { type: "kw-wire",
// host: HostSnapshot } to the parent on every change and answers
// { type: "kw-wire-ping" }; this component posts { type: "kw-wire-cmd", cmd:
// "approveControl" | "denyControl" | "revokeControl", viewerId? } back.
import { createElement, useEffect, useRef, useState } from "react";
import { kernelCatalog } from "virtual:unkernel-kernel";
import { CheckIcon, CopyIcon } from "./components/icons.tsx";
import { QrCode } from "./components/QrCode.tsx";
import type { AppMeta } from "./apps/types.ts";
import { wm, wm$ } from "./wm.ts";
import type { HostSnapshot } from "./wire/host.ts";

type Cmd = "approveControl" | "denyControl" | "revokeControl";

/** The RubyOS app's colours (a pink/red gem). */
export const RUBYOS_COLORS: [string, string] = ["#ec4899", "#7f1d3a"];

/** The RubyOS gem as a chrome stroke icon (Dock tiles, title bars). */
export function RubyIcon({ size = 13, className }: { size?: number; className?: string }) {
	return (
		<svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={className}>
			<path d="M7 4h10l4 5-9 11L3 9l4-5Z" />
			<path d="M3 9h18M9 4 7.5 9 12 20l4.5-11L9 4" />
		</svg>
	);
}

/** The RubyOS launcher app's descriptor, shared with its page app (apps/system/rubyos.ts). */
export const RUBYOS_APP = {
	id: "rubyos",
	title: "RubyOS",
	glyph: RubyIcon,
	colors: RUBYOS_COLORS,
} satisfies AppMeta;

/** The meta of every opened RubyOS window: not a launcher app id, so the pinned tile never claims a window. */
const RUBYOS_WINDOW_META: AppMeta = { ...RUBYOS_APP, id: "rubyos-window" };

/** Query parameters not copied into an instance's iframe URL. */
const DROP_PARAMS = ["host", "wire", "wirehost", "kiosk", "boot", "choose", "data", "datasize", "autosuspend", "instance"] as const;

/** Short viewer id for the share panel: the first 8 characters. */
const shortId = (id: string): string => (id.length > 8 ? id.slice(0, 8) : id);

/** The URL for one RubyOS window's kiosk iframe (fresh guest, Wire room auto-shared). */
function instanceUrl(): string {
	const p = new URLSearchParams(location.search);
	for (const k of DROP_PARAMS) p.delete(k);
	p.set("boot", "1");
	p.set("wirehost", "1");
	p.set("kiosk", "1");
	p.set("data", "0");
	p.set("autosuspend", "0");
	p.set("distro", "rubyos");
	if (kernelCatalog.length) {
		const ruby = kernelCatalog.filter((k) => k.distros.some((d) => d.name === "rubyos"));
		const pick =
			ruby.find((k) => /4\.19/.test(`${k.id} ${k.label} ${k.note}`)) ??
			ruby.find((k) => k.defaultDistro === "rubyos") ??
			ruby[0];
		if (pick) p.set("kernel", pick.id);
	}
	return `${location.pathname}?${p.toString()}`;
}

/** Validate a snapshot posted by an iframe and coerce the fields the panel uses. */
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

/** The body of a single opened RubyOS window: a kiosk iframe filling the whole body, with the share panel overlaying its top edge (never shortening it). */
export function RubyOSWindow({ index }: { index: number }) {
	const [url] = useState(instanceUrl);
	const [snap, setSnap] = useState<HostSnapshot | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [open, setOpen] = useState(true);
	const [copied, setCopied] = useState(false);
	const [copyNote, setCopyNote] = useState<string | null>(null);
	const iframe = useRef<HTMLIFrameElement>(null);
	const linkInput = useRef<HTMLInputElement>(null);
	const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const targetOrigin = location.origin === "null" ? "*" : location.origin;

	// The parent side of the iframe protocol (wire/auto.ts).
	useEffect(() => {
		const onMessage = (ev: MessageEvent): void => {
			const win = iframe.current?.contentWindow;
			if (!win || ev.source !== win) return;
			const d: unknown = ev.data;
			if (!d || typeof d !== "object" || (d as { type?: unknown }).type !== "kw-wire") return;
			setSnap(coerceHost((d as { host?: unknown }).host));
		};
		window.addEventListener("message", onMessage);
		return () => window.removeEventListener("message", onMessage);
	}, []);

	useEffect(() => () => {
		if (copyTimer.current !== null) clearTimeout(copyTimer.current);
	}, []);

	const sendCmd = (cmd: Cmd, viewerId?: string): void => {
		const win = iframe.current?.contentWindow;
		if (!win) return;
		win.postMessage({ type: "kw-wire-cmd", cmd, ...(viewerId !== undefined ? { viewerId } : {}) }, targetOrigin);
	};

	const handleLoad = (): void => {
		setError(null);
		// A fresh document starts with no session: forget the old snapshot.
		setSnap(null);
		const win = iframe.current?.contentWindow;
		if (win) win.postMessage({ type: "kw-wire-ping" }, targetOrigin);
	};

	async function copyLink(): Promise<void> {
		const text = snap?.shareUrl;
		if (!text) return;
		setCopyNote(null);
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
			const input = linkInput.current;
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
			setCopied(true);
			if (copyTimer.current !== null) clearTimeout(copyTimer.current);
			copyTimer.current = setTimeout(() => setCopied(false), 1800);
		} else {
			linkInput.current?.focus();
			linkInput.current?.select();
			setCopyNote("The link is selected: press Ctrl+C or ⌘C to copy it.");
		}
	}

	const players = snap ? snap.control.controllers.length : 0;
	const spectators = snap ? Math.max(0, snap.connected - players) : 0;
	const active = snap != null && snap.connected > 0;
	const statusText = !snap
		? "Starting RubyOS…"
		: active
			? `Live · ${snap.connected}/${snap.viewers} connected`
			: snap.status || "Waiting for viewers…";
	const dotClass = error ? "bg-err" : !snap ? "bg-warn animate-pulse" : active ? "bg-ok" : "bg-warn";

	return (
		<section
			data-rubyos-window={index}
			aria-label={`RubyOS ${index}`}
			className="relative h-full min-h-0 overflow-hidden bg-black font-sans text-fg"
		>
			<iframe
				ref={iframe}
				src={url}
				title={`RubyOS ${index}`}
				allow="clipboard-write; fullscreen; autoplay"
				className="absolute inset-0 h-full w-full border-0 bg-black"
				onLoad={handleLoad}
				onError={() => setError("RubyOS failed to load in this window. Check the browser console, or reload this page.")}
			/>

			{/* The share panel floats over the top of the guest display so the guest keeps the full window body. */}
			<div className="pointer-events-none absolute inset-x-0 top-0 z-20 flex flex-col">
			<header className="pointer-events-auto flex flex-none items-center gap-2 border-b border-line/70 bg-surface/90 px-2.5 py-1 shadow-sm backdrop-blur">
				<span aria-hidden="true" className={`h-1.5 w-1.5 flex-none rounded-full ${dotClass}`} />
				<span className="flex-none text-[11.5px] font-medium whitespace-nowrap">RubyOS {index}</span>
				<span className="min-w-0 flex-1 truncate text-[11px] text-muted" role="status" aria-live="polite" title={snap?.status || undefined}>
					{statusText}
				</span>
				{snap && (
					<>
						<code className="hidden min-w-0 max-w-[140px] truncate font-mono text-[10.5px] text-muted sm:inline" title={snap.room}>{snap.room}</code>
						<span className="flex-none text-[11px] whitespace-nowrap text-muted" title={`${snap.connected}/${snap.viewers} connected`}>
							{snap.connected}/{snap.viewers} · {players} {players === 1 ? "player" : "players"}
						</span>
					</>
				)}
				<button
					type="button"
					className="btn btn-sm h-6 flex-none px-2 text-[11px]"
					aria-expanded={open}
					onClick={() => setOpen((v) => !v)}
				>
					{open ? "Hide share panel" : "Show share panel"}
				</button>
			</header>

			{open && snap && (
				<div className="pointer-events-auto flex max-h-[min(70vh,420px)] flex-none flex-col gap-2 overflow-y-auto border-b border-line/70 bg-bg/90 px-2.5 py-2 shadow-lg backdrop-blur">
					<div className="flex flex-col items-start gap-2.5 sm:flex-row">
						<div className="flex-none self-center overflow-hidden rounded-xl bg-white sm:self-auto">
							<QrCode value={snap.shareUrl} size={92} title={`RubyOS ${index} join QR code`} />
						</div>
						<div className="flex min-w-0 flex-1 flex-col gap-1.5">
							<div className="text-[11px] text-muted">Scan to watch or play on a phone</div>
							<div className="flex min-w-0 items-center gap-1.5">
								<input
									ref={linkInput}
									type="text"
									readOnly
									value={snap.shareUrl}
									onFocus={(e) => e.currentTarget.select()}
									aria-label={`RubyOS ${index} share link`}
									className="field h-7 min-w-0 flex-1 px-2 text-[11.5px]"
								/>
								<button type="button" title="Copy share link" className="btn btn-sm h-7 flex-none px-2" onClick={() => void copyLink()}>
									{copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
									{copied ? "Copied" : "Copy"}
								</button>
							</div>
							<div className="text-[11px] leading-snug text-faint">
								Room <code className="font-mono text-fg" title={snap.room}>{snap.room}</code> · {snap.connected}/{snap.viewers} connected · {players} {players === 1 ? "player" : "players"} · {spectators} {spectators === 1 ? "spectator" : "spectators"}
								{snap.signalKind === "broadcast" && <span className="block">Same-browser only (no signal server)</span>}
							</div>
							{copyNote && <p className="text-[11px] text-warn">{copyNote}</p>}
						</div>
					</div>

					{snap.control.pending.map((id) => (
						<div key={`p-${id}`} className="flex flex-wrap items-center gap-1.5 rounded-md border border-warn/30 bg-warn/8 px-2 py-1">
							<span className="min-w-0 flex-1 text-[11.5px]">
								Viewer <code className="font-mono" title={id}>{shortId(id)}</code> wants to play
							</span>
							<button type="button" className="btn btn-primary btn-sm h-6 flex-none px-2 text-[11.5px]" onClick={() => sendCmd("approveControl", id)}>Allow</button>
							<button type="button" className="btn btn-sm h-6 flex-none px-2 text-[11.5px]" onClick={() => sendCmd("denyControl", id)}>Deny</button>
						</div>
					))}

					{snap.control.controllers.length > 0 && (
						<div className="flex flex-wrap items-center gap-1.5">
							<span className="text-[10.5px] tracking-wide text-faint uppercase">Players</span>
							{snap.control.controllers.map((id) => (
								<span key={`c-${id}`} className="inline-flex items-center gap-1 rounded-full border border-ok/35 bg-ok/10 py-0.5 pr-1 pl-2 text-[11px]">
									<code className="font-mono" title={id}>{shortId(id)}</code>
									<button type="button" className="btn btn-sm h-5 rounded px-1.5 text-[10.5px]" onClick={() => sendCmd("revokeControl", id)}>Revoke</button>
								</span>
							))}
							<button type="button" className="btn btn-danger btn-sm ml-auto h-6 flex-none px-2 text-[11.5px]" onClick={() => sendCmd("revokeControl")}>Revoke all</button>
						</div>
					)}
				</div>
			)}
			</div>

			{error && (
				<div role="alert" className="pointer-events-none absolute inset-x-0 bottom-0 z-10 border-t border-err/30 bg-bg/90 px-3 py-2 text-[12px] text-err">
					{error}
				</div>
			)}
		</section>
	);
}

/** The next RubyOS window number: the main instance counts as 1, so new windows start at 2. */
function nextIndex(): number {
	let max = 1;
	for (const w of wm.list()) {
		const m = /^rubyos-(\d+)$/.exec(w.id);
		if (m) max = Math.max(max, Number(m[1]));
	}
	return max + 1;
}

/** First geometry for window N: about 900x640 (62% x 68% of the workspace), centred, cascaded per window. */
function firstGeom(index: number): { x: number; y: number; w: number; h: number } {
	const { area } = wm$.get();
	const aw = area.w || 1280, ah = area.h || 800;
	const w = Math.min(900, Math.max(520, Math.round(aw * 0.62)));
	const h = Math.min(640, Math.max(360, Math.round(ah * 0.68)));
	const off = ((index - 2) % 6) * 28;
	const x = Math.max(0, Math.min(Math.max(0, aw - w), Math.round((aw - w) / 2) + off - 14));
	const y = Math.max(0, Math.min(Math.max(0, ah - h), Math.round((ah - h) / 2) + off - 14));
	return { x, y, w, h };
}

/** Open another RubyOS window (its own guest, Wire room and QR): never reuses an existing one. */
export function openRubyOS(): void {
	const index = nextIndex();
	wm.open({
		id: `rubyos-${index}`,
		meta: RUBYOS_WINDOW_META,
		title: `RubyOS ${index}`,
		minW: 420,
		minH: 320,
		...firstGeom(index),
		content: createElement(RubyOSWindow, { index }),
	});
}

/** Open count RubyOS windows (for ?host=N: the main instance is 1, so N - 1 extras). */
export function openRubyOSWindows(count: number): void {
	for (let i = 0; i < count; i++) openRubyOS();
}

/**
 * Whether N windows can sit side-by-side as columns: only on a wide landscape
 * viewport (not a phone or a portrait window), where each column stays at
 * least ~240 px wide.
 */
function columnLayoutFits(n: number): boolean {
	if (typeof window === "undefined") return false;
	if (wm$.get().compact) return false;
	if (window.innerWidth < 900 || window.innerWidth <= window.innerHeight) return false;
	return window.innerWidth >= n * 240;
}

/** The gap around and between tiled RubyOS columns (px). */
const TILE_GAP = 10;

/**
 * Arrange the given window ids (the main Display first, then the extra RubyOS
 * windows) as equal-width columns filling the workspace height, side by side.
 * Does nothing when the viewport is too narrow or portrait (columnLayoutFits).
 */
function tileRubyOSColumns(ids: string[]): void {
	const n = ids.length;
	if (n < 2 || !columnLayoutFits(n)) return;
	const { area } = wm$.get();
	if (!area.w || !area.h) return;
	const w = Math.floor((area.w - 2 * TILE_GAP - (n - 1) * TILE_GAP) / n);
	const h = area.h - 2 * TILE_GAP;
	if (w < 240 || h < 200) return;
	// restore() un-maximizes (and un-minimizes) and focuses; resize then sets the column exactly.
	for (let i = 0; i < n; i++) {
		const id = ids[i]!;
		const win = wm.get(id);
		if (!win) continue;
		if (win.maximized || win.snap || win.minimized) wm.restore(id);
		wm.resize(id, { x: TILE_GAP + i * (w + TILE_GAP), y: TILE_GAP, w, h });
	}
	const last = ids[n - 1]!;
	if (wm.get(last)) wm.focus(last);
}

/**
 * For ?host=N: wait for the main RubyOS Display window to open first (it opens
 * maximized and focused when the guest takes /dev/fb0). On a wide landscape
 * viewport, minimize the Terminal and tile the main Display plus the N-1 extra
 * RubyOS windows side-by-side as equal columns; on narrow/portrait viewports
 * (or after a timeout) just open the extra windows as usual.
 */
export function autoOpenRubyOSWindows(count: number): void {
	if (count <= 0) return;
	const start = Date.now();
	const tick = (): void => {
		if (wm.get("display") || Date.now() - start > 30000) {
			const n = count + 1;
			if (!columnLayoutFits(n)) {
				openRubyOSWindows(count);
				return;
			}
			// The Terminal is not part of the RubyOS row: minimize it for a clean layout.
			if (wm.get("terminal-1")) wm.minimize("terminal-1");
			// Un-maximize the main Display first so the Dock shows and the workspace's area settles.
			const display = wm.get("display");
			if (display && (display.maximized || display.snap)) wm.restore("display");
			setTimeout(() => {
				const before = new Set(wm.list().map((w) => w.id));
				openRubyOSWindows(count);
				const added = wm.list().map((w) => w.id).filter((id) => !before.has(id));
				const ids = [...(wm.get("display") ? ["display"] : []), ...added];
				tileRubyOSColumns(ids);
			}, 180);
			return;
		}
		setTimeout(tick, 200);
	};
	tick();
}
