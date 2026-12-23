// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
// The host dashboard (?host=2, ?host=3, ...; entry.ts routes here without
// booting a kernel on this page): N (1 to 4, default 3) independent RubyOS
// instances in one tab, each in an iframe (same origin) launched with
// ?wirehost=1 so it auto-shares its guest display over Wire as soon as its
// display opens. Each instance runs its own kernel, desktop and Wire room.
//
// One desktop, not N: the page has a single slim top bar, one Dock and a
// small window manager of its own, with one window per RubyOS instance. Each
// iframe loads with ?kiosk=1 (style.css :root[data-kiosk]), so nothing of the
// instance's own page chrome (top bar, Dock, keys, launcher, overlays) shows:
// the iframe is only the guest's full-bleed display, sitting in a host window
// that has a draggable title bar (Share/QR, Minimize, Maximize), a collapsible
// share panel (room code, QR code of the share link, share link with Copy,
// viewer/player counts, pending player requests Allow/Deny and current players
// Revoke/Revoke all) and the Dock's tile for that window. Windows tile on
// load (N=1 fills, 2 side by side, 3 columns, 4 a 2x2 grid), then drag and
// maximize; minimizing or hiding a window only hides it by CSS, so its iframe
// stays mounted and its VM and room keep running. The page never boots a
// guest itself.
//
// The iframe URLs copy every query parameter of this page except the ones
// that select this dashboard or a prior boot (host, wire, wirehost, boot,
// choose, data, datasize, autosuspend, instance, kiosk), then set boot=1,
// wirehost=1, kiosk=1, data=0, autosuspend=0; distro defaults to rubyos, and
// kernel defaults to the catalog entry that has a rubyos image (preferring
// 4.19 or the entry whose default distro is rubyos). wisp, wireSignal, mem,
// cpus, jit, display, sound and the rest pass through.
//
// Each instance (wire/auto.ts) posts { type: "kw-wire", host: HostSnapshot }
// to its parent on every snapshot change and answers a { type: "kw-wire-ping" }
// with the current snapshot; on iframe load this page sends the ping. Commands
// go back with { type: "kw-wire-cmd", cmd, viewerId } to the iframe's window
// (same origin).
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { kernelCatalog } from "virtual:unkernel-kernel";
import { CheckIcon, CopyIcon, DisplayIcon, MaxIcon, MinIcon, UnmaxIcon } from "./components/icons.tsx";
import { QrCode } from "./components/QrCode.tsx";
import type { HostSnapshot } from "./wire/host.ts";

type Cmd = "approveControl" | "denyControl" | "revokeControl";

interface Rect {
	x: number;
	y: number;
	w: number;
	h: number;
}

/** Query parameters not copied into an instance's iframe URL. */
const DROP_PARAMS = ["host", "wire", "wirehost", "boot", "choose", "data", "datasize", "autosuspend", "instance", "kiosk"] as const;

const PILL = "inline-flex flex-none items-center gap-1.5 rounded-full border border-line bg-bg px-2 py-0.5 text-[11.5px] text-muted";

/** The gap between tiled windows and the margin round them, in px. */
const GAP = 10;
const MARGIN = 10;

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
 * the dashboard's own and per-boot ones, plus boot=1, wirehost=1, kiosk=1,
 * data=0, autosuspend=0, and defaults for distro (rubyos) and kernel (a
 * catalog entry with RubyOS, preferring 4.19 or the rubyos default).
 */
function instanceUrl(): string {
	const p = new URLSearchParams(location.search);
	for (const k of DROP_PARAMS) p.delete(k);
	p.set("boot", "1");
	p.set("wirehost", "1");
	p.set("kiosk", "1");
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

/** The tile geometry for window i of n in a workspace of W x H. */
function tileRect(n: number, i: number, W: number, H: number): Rect {
	const cols = n <= 1 ? 1 : n === 2 ? 2 : n === 3 ? 3 : 2;
	const rows = n === 4 ? 2 : 1;
	const w = Math.max(1, (W - 2 * MARGIN - (cols - 1) * GAP) / cols);
	const h = Math.max(1, (H - 2 * MARGIN - (rows - 1) * GAP) / rows);
	const col = i % cols;
	const row = Math.floor(i / cols);
	return { x: Math.round(MARGIN + col * (w + GAP)), y: Math.round(MARGIN + row * (h + GAP)), w: Math.round(w), h: Math.round(h) };
}

/** Keep a dragged (or stale on resize) window inside the workspace. */
function clampRect(r: Rect, W: number, H: number): Rect {
	const maxW = Math.max(1, W);
	const maxH = Math.max(1, H);
	const w = Math.min(Math.max(1, r.w), maxW);
	const h = Math.min(Math.max(1, r.h), maxH);
	return {
		x: Math.min(Math.max(0, r.x), Math.max(0, maxW - w)),
		y: Math.min(Math.max(0, r.y), Math.max(0, maxH - h)),
		w,
		h,
	};
}

function TitleButton({ label, onClick, pressed, disabled, children }: {
	label: string;
	onClick: () => void;
	pressed?: boolean;
	disabled?: boolean;
	children: ReactNode;
}) {
	return (
		<button
			type="button"
			title={label}
			aria-label={label}
			aria-pressed={pressed}
			disabled={disabled}
			onClick={onClick}
			className="grid h-full min-w-6 flex-none place-items-center rounded-md px-1 text-faint transition-colors hover:bg-ink/8 hover:text-fg disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-faint"
		>
			{children}
		</button>
	);
}

function HostDashboard() {
	const [n] = useState(parseHostCount);
	const [url] = useState(instanceUrl);
	const [snaps, setSnaps] = useState<Array<HostSnapshot | null>>(() => Array(n).fill(null));
	const [errors, setErrors] = useState<Array<string | null>>(() => Array(n).fill(null));
	const [copied, setCopied] = useState<number | null>(null);
	const [copyNotes, setCopyNotes] = useState<Array<string | null>>(() => Array(n).fill(null));
	const [focus, setFocus] = useState(0);
	const [zOrder, setZOrder] = useState<number[]>(() => Array.from({ length: n }, (_, i) => i));
	const [mins, setMins] = useState<boolean[]>(() => Array(n).fill(false));
	const [maxed, setMaxed] = useState<boolean[]>(() => Array(n).fill(false));
	const [geoms, setGeoms] = useState<Array<Rect | null>>(() => Array.from({ length: n }, () => null));
	const [shares, setShares] = useState<boolean[]>(() => Array(n).fill(true));
	const [area, setArea] = useState<{ w: number; h: number }>(() => ({
		w: typeof innerWidth === "number" ? innerWidth : 1024,
		h: Math.max(1, (typeof innerHeight === "number" ? innerHeight : 768) - 92),
	}));
	const iframes = useRef<Array<HTMLIFrameElement | null>>([]);
	const linkInputs = useRef<Array<HTMLInputElement | null>>([]);
	const copyTimers = useRef<Array<ReturnType<typeof setTimeout> | null>>([]);
	const workspaceRef = useRef<HTMLElement>(null);
	const drag = useRef<{ i: number; pointerId: number; startX: number; startY: number; rect: Rect; moved: boolean } | null>(null);
	const dragEnd = useRef(0);

	// The workspace is the area between the top bar and the Dock; the tiled
	// geometry follows its size.
	useLayoutEffect(() => {
		const el = workspaceRef.current;
		if (!el) return;
		const measure = (): void => {
			const w = el.clientWidth;
			const h = el.clientHeight;
			setArea((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
		};
		measure();
		if (typeof ResizeObserver !== "function") {
			addEventListener("resize", measure);
			return () => removeEventListener("resize", measure);
		}
		const ro = new ResizeObserver(measure);
		ro.observe(el);
		return () => ro.disconnect();
	}, []);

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
			next[i] = "RubyOS failed to load in this window. Check the browser console, or reload this page.";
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

	/** Raise and focus window i (no DOM focus move into the iframe). */
	const focusWindow = (i: number): void => {
		setFocus(i);
		setZOrder((prev) => (prev[prev.length - 1] === i ? prev : [...prev.filter((x) => x !== i), i]));
	};

	const restoreWindow = (i: number): void => {
		setMins((prev) => (prev[i] ? prev.map((v, j) => (j === i ? false : v)) : prev));
		focusWindow(i);
	};

	const minimizeWindow = (i: number): void => {
		const nextMins = mins.map((v, j) => (j === i ? true : v));
		setMins(nextMins);
		if (focus === i) {
			const next = [...zOrder].reverse().find((j) => j !== i && !nextMins[j]);
			if (next !== undefined) focusWindow(next);
		}
	};

	const toggleMax = (i: number): void => {
		setMaxed((prev) => prev.map((v, j) => (j === i ? !v : v)));
		focusWindow(i);
	};

	const toggleShare = (i: number): void => {
		setShares((prev) => prev.map((v, j) => (j === i ? !v : v)));
	};

	const rectOf = (i: number): Rect => {
		if (maxed[i]) return { x: 0, y: 0, w: Math.max(1, area.w), h: Math.max(1, area.h) };
		const g = geoms[i];
		return g ? clampRect(g, area.w, area.h) : tileRect(n, i, area.w, area.h);
	};

	const onTitleDown = (e: ReactPointerEvent<HTMLElement>, i: number): void => {
		if (e.button !== 0 || (e.target as Element).closest("button")) return;
		e.preventDefault();
		focusWindow(i);
		if (maxed[i]) return;
		drag.current = { i, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, rect: rectOf(i), moved: false };
		try {
			e.currentTarget.setPointerCapture(e.pointerId);
		} catch { /* capture is optional */ }
	};

	const onTitleMove = (e: ReactPointerEvent<HTMLElement>): void => {
		const d = drag.current;
		if (!d || d.pointerId !== e.pointerId) return;
		const dx = e.clientX - d.startX;
		const dy = e.clientY - d.startY;
		if (!d.moved && Math.hypot(dx, dy) < 3) return;
		d.moved = true;
		const r = clampRect({ x: d.rect.x + dx, y: d.rect.y + dy, w: d.rect.w, h: d.rect.h }, area.w, area.h);
		setGeoms((prev) => prev.map((g, j) => (j === d.i ? r : g)));
	};

	const onTitleUp = (e: ReactPointerEvent<HTMLElement>): void => {
		const d = drag.current;
		if (!d || d.pointerId !== e.pointerId) return;
		if (d.moved) dragEnd.current = performance.now();
		drag.current = null;
		try {
			e.currentTarget.releasePointerCapture(e.pointerId);
		} catch { /* already released */ }
	};

	const ready = snaps.filter(Boolean).length;
	const live = snaps.filter((s) => s !== null && s.connected > 0).length;
	const liveViewers = snaps.reduce((sum, s) => sum + (s ? s.connected : 0), 0);

	return (
		<div
			className="fixed inset-0 flex flex-col overflow-hidden bg-bg font-sans text-fg"
			style={{ background: "radial-gradient(130% 90% at 50% -10%, #171717 0%, #070707 55%, #000 100%)" }}
		>
			<header className="flex h-8 flex-none items-center gap-3 border-b border-line bg-surface px-3">
				<div className="flex min-w-0 flex-1 items-baseline gap-2.5">
					<h1 className="flex-none text-[12.5px] font-semibold leading-none tracking-tight">RubyOS Host</h1>
					<p className="hidden min-w-0 truncate text-[11px] leading-none text-muted sm:block">
						{n} RubyOS {n === 1 ? "window" : "windows"} · scan a window's QR to join on a phone
					</p>
				</div>
				<span className={PILL} role="status" aria-live="polite" title={`${ready} of ${n} sharing ready`}>
					<span aria-hidden="true" className={`h-1.5 w-1.5 flex-none rounded-full ${ready === n ? (live > 0 ? "bg-ok" : "bg-warn") : "bg-warn animate-pulse"}`} />
					<span className="whitespace-nowrap">
						{ready === n
							? live > 0
								? `${liveViewers} ${liveViewers === 1 ? "viewer" : "viewers"} · ${live}/${n} live`
								: `${n}/${n} ready`
							: `${ready}/${n} ready`}
					</span>
				</span>
			</header>

			<main ref={workspaceRef} className="relative min-h-0 flex-1 overflow-hidden" aria-label="RubyOS windows">
				{Array.from({ length: n }, (_, i) => {
					const snap = snaps[i];
					const error = errors[i];
					const minimized = mins[i];
					const maximized = maxed[i];
					const focused = focus === i && !minimized;
					const rect = rectOf(i);
					const players = snap ? snap.control.controllers.length : 0;
					const spectators = snap ? Math.max(0, snap.connected - players) : 0;
					const active = snap != null && snap.connected > 0;
					const statusText = !snap
						? "Starting RubyOS…"
						: active
							? `Live · ${snap.connected}/${snap.viewers} connected`
							: snap.status || "Waiting for viewers…";
					const z = zOrder.indexOf(i);
					return (
						<section
							key={i}
							id={`host-win-${i + 1}`}
							role="group"
							aria-label={`RubyOS ${i + 1}`}
							inert={minimized || undefined}
							onPointerDown={() => focusWindow(i)}
							className={`absolute flex flex-col overflow-hidden rounded-[10px] border bg-surface text-fg ${minimized ? "invisible pointer-events-none" : ""}`}
							style={{
								left: rect.x,
								top: rect.y,
								width: rect.w,
								height: rect.h,
								zIndex: z + 1,
								borderColor: focused ? "var(--wm-border-focus)" : "var(--wm-border)",
								boxShadow: maximized ? "none" : focused ? "var(--wm-shadow-focus)" : "var(--wm-shadow)",
								borderRadius: maximized ? 0 : 10,
							}}
						>
							<header
								className={`flex h-8 flex-none touch-none items-center gap-1.5 border-b pr-1 pl-2.5 select-none ${maximized ? "cursor-default" : "cursor-grab active:cursor-grabbing"}`}
								style={{ background: focused ? "var(--wm-title-bg-focus)" : "var(--wm-title-bg)", borderColor: "var(--wm-title-line)" }}
								onPointerDown={(e) => onTitleDown(e, i)}
								onPointerMove={onTitleMove}
								onPointerUp={onTitleUp}
								onPointerCancel={onTitleUp}
								onDoubleClick={(e) => {
									if ((e.target as Element).closest("button") || performance.now() - dragEnd.current < 300) return;
									toggleMax(i);
								}}
							>
								<span
									aria-hidden="true"
									className={`h-1.5 w-1.5 flex-none rounded-full ${error ? "bg-err" : !snap ? "bg-warn animate-pulse" : active ? "bg-ok" : "bg-warn"}`}
								/>
								<span className="flex flex-none text-faint"><DisplayIcon size={13} /></span>
								<span className="flex-none whitespace-nowrap text-[12.5px] font-medium">RubyOS {i + 1}</span>
								{snap && (
									<code className="hidden min-w-0 truncate font-mono text-[11px] text-muted lg:inline" title={snap.room}>{snap.room}</code>
								)}
								<span className="min-w-0 flex-1 truncate text-[11px] text-muted" role="status" aria-live="polite" title={snap?.status || undefined}>
									{statusText}
								</span>
								<div className="flex h-full flex-none items-center gap-0.5 py-1">
									<TitleButton
										label={shares[i] ? `Hide RubyOS ${i + 1} QR and sharing` : `Show RubyOS ${i + 1} QR and sharing`}
										pressed={shares[i]}
										disabled={!snap}
										onClick={() => toggleShare(i)}
									>
										<span className="text-[10px] font-semibold tracking-wide">QR</span>
									</TitleButton>
									<TitleButton label="Minimize" onClick={() => minimizeWindow(i)}>
										<MinIcon size={14} />
									</TitleButton>
									<TitleButton label={maximized ? "Restore" : "Maximize"} onClick={() => toggleMax(i)}>
										{maximized ? <UnmaxIcon size={13} /> : <MaxIcon size={13} />}
									</TitleButton>
								</div>
							</header>

							{shares[i] && snap && (
								<div className="flex max-h-[60%] flex-none flex-col gap-2 overflow-y-auto border-b border-line bg-bg px-2.5 py-2">
									<div className="flex items-start gap-2.5">
										<div className="flex-none overflow-hidden rounded-xl bg-white">
											<QrCode value={snap.shareUrl} size={92} title={`RubyOS ${i + 1} join QR code`} />
										</div>
										<div className="flex min-w-0 flex-1 flex-col gap-1.5">
											<div className="text-[11px] text-muted">Scan to watch or play on a phone</div>
											<div className="flex min-w-0 items-center gap-1.5">
												<input
													ref={(el) => { linkInputs.current[i] = el; }}
													type="text"
													readOnly
													value={snap.shareUrl}
													onFocus={(e) => e.currentTarget.select()}
													aria-label={`RubyOS ${i + 1} share link`}
													className="field h-7 min-w-0 flex-1 px-2 text-[11.5px]"
												/>
												<button type="button" title="Copy share link" className="btn btn-sm h-7 flex-none px-2" onClick={() => void copyLink(i)}>
													{copied === i ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
													{copied === i ? "Copied" : "Copy"}
												</button>
											</div>
											<div className="text-[11px] leading-snug text-faint">
												Room <code className="font-mono text-fg" title={snap.room}>{snap.room}</code> · {snap.connected}/{snap.viewers} connected · {players} {players === 1 ? "player" : "players"} · {spectators} {spectators === 1 ? "spectator" : "spectators"}
												{snap.signalKind === "broadcast" && <span className="block">Same-browser only (no signal server)</span>}
											</div>
											{copyNotes[i] && <p className="text-[11px] text-warn">{copyNotes[i]}</p>}
										</div>
									</div>

									{snap.control.pending.map((id) => (
										<div key={`p-${id}`} className="flex flex-wrap items-center gap-1.5 rounded-md border border-warn/30 bg-warn/8 px-2 py-1">
											<span className="min-w-0 flex-1 text-[11.5px]">
												Viewer <code className="font-mono" title={id}>{shortId(id)}</code> wants to play
											</span>
											<button type="button" className="btn btn-primary btn-sm h-6 flex-none px-2 text-[11.5px]" onClick={() => sendCmd(i, "approveControl", id)}>Allow</button>
											<button type="button" className="btn btn-sm h-6 flex-none px-2 text-[11.5px]" onClick={() => sendCmd(i, "denyControl", id)}>Deny</button>
										</div>
									))}

									{snap.control.controllers.length > 0 && (
										<div className="flex flex-wrap items-center gap-1.5">
											<span className="text-[10.5px] tracking-wide text-faint uppercase">Players</span>
											{snap.control.controllers.map((id) => (
												<span key={`c-${id}`} className="inline-flex items-center gap-1 rounded-full border border-ok/35 bg-ok/10 py-0.5 pr-1 pl-2 text-[11px]">
													<code className="font-mono" title={id}>{shortId(id)}</code>
													<button type="button" className="btn btn-sm h-5 rounded px-1.5 text-[10.5px]" onClick={() => sendCmd(i, "revokeControl", id)}>Revoke</button>
												</span>
											))}
											<button type="button" className="btn btn-danger btn-sm ml-auto h-6 flex-none px-2 text-[11.5px]" onClick={() => sendCmd(i, "revokeControl")}>Revoke all</button>
										</div>
									)}
								</div>
							)}

							<div className="relative min-h-0 flex-1 bg-black">
								<iframe
									ref={(el) => { iframes.current[i] = el; }}
									src={url}
									title={`RubyOS ${i + 1}`}
									allow="clipboard-write; fullscreen; autoplay"
									className="absolute inset-0 h-full w-full border-0 bg-black"
									onLoad={() => handleLoad(i)}
									onError={() => handleError(i)}
									onFocus={() => focusWindow(i)}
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
			</main>

			<footer className="relative z-30 flex h-[60px] flex-none items-center justify-center px-2 pb-[env(safe-area-inset-bottom)] select-none" aria-label="RubyOS windows">
				<nav className="dock-pill items-center gap-1" aria-label="RubyOS windows">
					{Array.from({ length: n }, (_, i) => {
						const snap = snaps[i];
						const error = errors[i];
						const minimized = mins[i];
						const focusedHere = focus === i && !minimized;
						const dot = minimized ? "dim" : error ? "error" : !snap ? "busy" : snap.connected > 0 ? "on" : "busy";
						const dotClass = dot === "on" ? "bg-ok" : dot === "error" ? "bg-err" : dot === "dim" ? "bg-faint" : "bg-warn animate-pulse";
						return (
							<button
								key={i}
								type="button"
								aria-label={`RubyOS ${i + 1}${minimized ? " (minimized)" : focusedHere ? " (focused)" : ""}`}
								aria-pressed={focusedHere}
								title={minimized ? `RubyOS ${i + 1} · minimized` : snap ? `RubyOS ${i + 1} · room ${snap.room}` : `RubyOS ${i + 1} · starting`}
								onClick={() => restoreWindow(i)}
								className={`relative flex w-[58px] flex-none flex-col items-center gap-1 rounded-[11px] px-1 pt-0.5 pb-1 text-fg transition-colors hover:bg-ink/8 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent ${minimized ? "opacity-70" : ""}`}
							>
								<span
									className="grid h-[34px] w-[34px] place-items-center rounded-[10px] border border-ink/10 shadow-[inset_0_1px_0_rgb(255_255_255/6%)]"
									style={{ background: focusedHere ? "rgb(150 150 150 / 34%)" : "rgb(0 0 0 / 24%)" }}
								>
									<span
										className="grid h-[86%] w-[86%] place-items-center rounded-full text-white"
										style={{ backgroundImage: "linear-gradient(135deg, #ff6b6b 0%, #c44bff 55%, #5b8cff 100%)" }}
									>
										<DisplayIcon size={17} />
									</span>
								</span>
								<span className="flex max-w-full items-center gap-1 text-[10.5px] leading-none">
									<span aria-hidden="true" className={`h-1.5 w-1.5 flex-none rounded-full ${dotClass}`} />
									<span className="truncate">RubyOS {i + 1}</span>
								</span>
							</button>
						);
					})}
				</nav>
			</footer>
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
