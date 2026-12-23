// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
// The Wire window's body (wire.ts opens the window, wm.ts draws its frame):
// - Idle/error: explains Wire and offers "Share screen or tab"
//   (#wire-start-screen, getDisplayMedia) and "Share guest display"
//   (#wire-start-display, the guest's #fb canvas). Errors show a friendly
//   message (#wire-error) and the same buttons retry.
// - Live: sharing mode, room id, the share link (#wire-link) with a Copy
//   link button (#wire-copy, clipboard with a select/execCommand fallback)
//   and a QR code, viewer count (#wire-viewers), signaling mode and status
//   (#wire-status), and Stop sharing (#wire-stop). No local preview (avoids a
//   hall of mirrors); viewers get the read-only stream through wire/host.ts
//   until the host approves them as players. Multiple viewers can be players
//   at once alongside the host (shared control): the guest display keeps
//   accepting local input, approved players move/click/type at the same time,
//   and spectators stay read-only. #wire-control-active lists each controller
//   with Revoke (#wire-revoke-control on the first) and Revoke all
//   (#wire-revoke-all) when more than one; #wire-control-request lists each
//   pending viewer with Allow (#wire-allow-control on the first) / Deny
//   (#wire-deny-control), plus Allow all / Deny all when more than one;
//   otherwise #wire-control-idle says viewers are read-only until approved.
//   Terminal access is independent of remote control: the host's
//   live.terminal state shows the active viewer's guest shell
//   (#wire-terminal-active, #wire-terminal-revoke) or a pending request
//   (#wire-terminal-request with #wire-terminal-allow / #wire-terminal-deny),
//   else #wire-terminal-idle. A viewer gets a separate guest shell (their own
//   user account) in a separate guest terminal. New pending control or
//   terminal viewers are announced with KW.ui.toast when available.
// Unmounting (closing the window) stops the host session and its capture.
import { useEffect, useRef, useState } from "react";
import { KW } from "../kw.ts";
import { captureGuestDisplay, captureScreen } from "../wire/capture.ts";
import { startHostSession, type HostSession, type HostSnapshot } from "../wire/host.ts";
import type { CaptureMode } from "../wire/types.ts";
import { CheckIcon, CopyIcon, DesktopIcon, DisplayIcon, WireIcon } from "./icons.tsx";
import { QrCode } from "./QrCode.tsx";

type Phase = "idle" | "starting" | "live" | "error";

/** Short viewer id for the host UI: the first 8 characters, ellipsized if longer. */
function shortViewerId(id: string): string {
	return id.length > 8 ? `${id.slice(0, 8)}…` : id;
}

function errorText(e: unknown, mode: CaptureMode): string {
	if (e instanceof DOMException) {
		if (e.name === "NotAllowedError" || e.name === "AbortError") return "Screen sharing was cancelled.";
		if (e.name === "NotSupportedError") return "Screen sharing is not available in this browser. Share the guest display instead.";
	}
	const msg = e instanceof Error ? e.message : String(e);
	if (msg) return msg;
	return mode === "screen" ? "Could not start screen sharing." : "Could not start guest display sharing.";
}

export function Wire({ id = "wire" }: { id?: string }) {
	const [phase, setPhase] = useState<Phase>("idle");
	const [mode, setMode] = useState<CaptureMode | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);
	const [host, setHost] = useState<HostSession | null>(null);
	const [snap, setSnap] = useState<HostSnapshot | null>(null);
	const [copied, setCopied] = useState(false);
	const [copyNote, setCopyNote] = useState<string | null>(null);
	const hostRef = useRef<HostSession | null>(null);
	const mounted = useRef(true);
	const linkRef = useRef<HTMLInputElement>(null);
	const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const notifiedPending = useRef<Set<string>>(new Set());
	const lastPendingTerminal = useRef<string | null>(null);

	// Closing the window unmounts this: stop sharing and release the capture.
	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
			if (copiedTimer.current !== null) clearTimeout(copiedTimer.current);
			hostRef.current?.stop("Sharing stopped.");
			hostRef.current = null;
		};
	}, []);

	useEffect(() => {
		if (!host) return;
		setSnap(host.snapshot());
		return host.subscribe(() => setSnap(host.snapshot()));
	}, [host]);

	// Announce each viewer asking for control (once per pending id; forget ids
	// once they are no longer pending and not controllers).
	useEffect(() => {
		const pending = snap?.control?.pending ?? [];
		const controllers = snap?.control?.controllers ?? [];
		const notified = notifiedPending.current;
		for (const id of [...notified]) {
			if (!pending.includes(id) && !controllers.includes(id)) notified.delete(id);
		}
		for (const id of pending) {
			if (controllers.includes(id) || notified.has(id)) continue;
			notified.add(id);
			try {
				KW?.ui?.toast(`Viewer ${shortViewerId(id)} requests control.`);
			} catch { /* the toast is optional */ }
		}
	}, [snap]);

	// Announce a new viewer asking for a terminal (once per pending id; clears when resolved).
	const pendingTerminal = snap?.terminal?.pending ?? null;
	const activeTerminal = snap?.terminal?.active ?? null;
	useEffect(() => {
		if (!pendingTerminal || pendingTerminal === activeTerminal) {
			lastPendingTerminal.current = null;
			return;
		}
		if (lastPendingTerminal.current === pendingTerminal) return;
		lastPendingTerminal.current = pendingTerminal;
		try {
			KW?.ui?.toast(`Viewer ${shortViewerId(pendingTerminal)} requests terminal access.`);
		} catch { /* the toast is optional */ }
	}, [pendingTerminal, activeTerminal]);

	async function start(kind: CaptureMode): Promise<void> {
		if (phase === "starting" || phase === "live") return;
		setPhase("starting");
		setMode(kind);
		setError(null);
		setNotice(null);
		setCopyNote(null);
		setCopied(false);
		try {
			const capture = kind === "screen" ? await captureScreen() : captureGuestDisplay();
			if (!mounted.current) {
				capture.stop();
				return;
			}
			let session: HostSession | null = null;
			try {
				session = startHostSession({
					capture,
					onStop: (reason) => {
						if (!mounted.current || hostRef.current !== session) return;
						hostRef.current = null;
						setHost(null);
						setSnap(null);
						setMode(null);
						setPhase("idle");
						setNotice(reason);
					},
				});
			} catch (e) {
				capture.stop();
				throw e;
			}
			hostRef.current = session;
			setHost(session);
			setSnap(session.snapshot());
			setPhase("live");
		} catch (e) {
			if (!mounted.current) return;
			setPhase("error");
			setError(errorText(e, kind));
		}
	}

	function stopHost(): void {
		hostRef.current?.stop("Sharing stopped.");
	}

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
			const input = linkRef.current;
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
		if (!mounted.current) return;
		if (ok) {
			setCopied(true);
			if (copiedTimer.current !== null) clearTimeout(copiedTimer.current);
			copiedTimer.current = setTimeout(() => { if (mounted.current) setCopied(false); }, 1800);
		} else {
			linkRef.current?.focus();
			linkRef.current?.select();
			setCopyNote("The link is selected: press Ctrl+C or ⌘C to copy it.");
		}
	}

	const live = phase === "live" && snap ? snap : null;
	const control: { pending: string[]; controllers: string[] } = live?.control ?? { pending: [], controllers: [] };
	const terminal: { pending: string | null; active: string | null } = live?.terminal ?? { pending: null, active: null };

	return (
		<div id={id} className="absolute inset-0 flex flex-col overflow-y-auto bg-bg text-fg outline-none">
			<div className="mx-auto flex w-full max-w-[560px] flex-1 flex-col gap-4 p-4 sm:p-5">
				<header className="flex items-start gap-3">
					<span className="grid h-10 w-10 flex-none place-items-center rounded-xl text-white" style={{ background: "linear-gradient(135deg, #7c3aed, #2e1065)" }} aria-hidden="true">
						<WireIcon size={20} />
					</span>
					<div className="min-w-0">
						<h1 className="text-[16px] font-semibold leading-tight tracking-tight">Wire</h1>
						<p className="mt-0.5 text-[12.5px] leading-snug text-muted">
							Share this session with viewers. They watch read-only in their browser until you approve them as players or for terminal access.
						</p>
					</div>
				</header>

				{live ? (
					<section className="flex flex-col gap-4" aria-label="Sharing session">
						<div className="flex flex-wrap items-center gap-2">
							<span className="inline-flex items-center gap-1.5 rounded-full bg-ok/12 px-2.5 py-1 text-[12px] font-medium text-ok">
								<span className="h-1.5 w-1.5 rounded-full bg-ok" aria-hidden="true" />
								Sharing live
							</span>
							<span id="wire-mode" className="rounded-full border border-line px-2.5 py-1 text-[12px] text-muted">
								{live.mode === "screen" ? "Screen or tab" : "Guest display"}
							</span>
							<span className="rounded-full border border-line px-2.5 py-1 text-[12px] text-muted">
								Room <code id="wire-room" className="font-mono text-fg">{live.room}</code>
							</span>
						</div>

						<div className="flex flex-col gap-1.5">
							<label htmlFor="wire-link" className="text-[12px] font-medium text-muted">Share link</label>
							<div className="flex flex-col gap-3 sm:flex-row sm:items-start">
								<div className="flex min-w-0 flex-1 flex-col gap-2">
									<div className="flex flex-col gap-2 sm:flex-row">
										<input
											id="wire-link" ref={linkRef} type="text" readOnly value={live.shareUrl}
											onFocus={(e) => e.currentTarget.select()}
											className="field h-8 min-w-0 flex-1 px-2.5 text-[12px] sm:text-[12.5px]"
										/>
										<button id="wire-copy" type="button" className="btn btn-sm sm:h-8" onClick={() => void copyLink()}>
											{copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
											{copied ? "Copied" : "Copy link"}
										</button>
									</div>
									{copyNote && <p id="wire-copy-note" className="text-[11.5px] text-warn">{copyNote}</p>}
									<p className="text-[11.5px] leading-snug text-faint">
										Viewers open this link in another tab or on another device. Keep this window open while sharing.
									</p>
								</div>
								<QrCode value={live.shareUrl} size={132} />
							</div>
						</div>

						<div className="grid grid-cols-2 gap-2">
							<div className="rounded-lg border border-line bg-surface px-3 py-2.5">
								<div className="text-[11px] tracking-wide text-faint uppercase">Viewers</div>
								<div className="mt-0.5 text-[20px] leading-none font-semibold tabular-nums"><span id="wire-viewers">{live.viewers}</span></div>
								<div className="mt-1 text-[11.5px] text-muted">
									{live.connected ? `${live.connected} connected` : live.viewers ? "Connecting…" : "None yet"}
								</div>
							</div>
							<div className="rounded-lg border border-line bg-surface px-3 py-2.5">
								<div className="text-[11px] tracking-wide text-faint uppercase">Signaling</div>
								<div id="wire-signal-kind" className="mt-1 text-[12.5px] font-medium">
									{live.signalKind === "websocket" ? "WebSocket" : "Local (same browser)"}
								</div>
								<div className="mt-1 text-[11.5px] text-muted">
									{live.signalKind === "websocket" ? "Viewers can join from other devices." : "Only tabs in this browser can watch."}
								</div>
							</div>
						</div>

						<div id="wire-status" role="status" aria-live="polite" className="rounded-lg border border-line bg-surface px-3 py-2 text-[12.5px] text-muted">
							{live.status}
						</div>

						{control.controllers.length > 0 && (
							<div id="wire-control-active" role="status" aria-live="polite" className="flex flex-col gap-2 rounded-lg border border-warn/35 bg-warn/10 px-3 py-2.5">
								<div className="flex flex-wrap items-start justify-between gap-2">
									<div className="flex min-w-0 flex-1 items-start gap-2">
										<span className="mt-1.5 h-1.5 w-1.5 flex-none animate-pulse rounded-full bg-warn" aria-hidden="true" />
										<div className="min-w-0">
											<div className="text-[12.5px] font-medium text-fg">
												{control.controllers.length === 1 ? "1 player has control" : `${control.controllers.length} players have control`}
											</div>
											<p className="mt-0.5 text-[11.5px] leading-snug text-muted">
												Approved players share the mouse and keyboard with you and can move at the same time. Spectators stay read-only.
												{live.mode === "screen" && " Pointer control is mapped to the guest display; use Share guest display for accurate pointer positions."}
											</p>
										</div>
									</div>
									{control.controllers.length > 1 && (
										<button id="wire-revoke-all" type="button" className="btn btn-danger btn-sm flex-none" onClick={() => host?.revokeControl()}>Revoke all</button>
									)}
								</div>
								<ul className="flex flex-col gap-1.5">
									{control.controllers.map((viewerId, index) => (
										<li key={viewerId} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line/60 bg-bg/40 px-2.5 py-1.5">
											<code className="min-w-0 font-mono text-[12px] break-all text-fg" title={viewerId}>{shortViewerId(viewerId)}</code>
											<button
												id={index === 0 ? "wire-revoke-control" : undefined}
												type="button"
												className="btn btn-danger btn-sm flex-none"
												onClick={() => host?.revokeControl(viewerId)}
											>
												Revoke
											</button>
										</li>
									))}
								</ul>
							</div>
						)}

						{control.pending.length > 0 && (
							<div id="wire-control-request" role="group" aria-label="Remote control requests" className="flex flex-col gap-2 rounded-lg border border-warn/30 bg-warn/8 px-3 py-2.5">
								<p className="text-[11.5px] leading-snug text-muted">
									Approved players can type into the guest display (or the focused terminal when no display app is open) and use the mouse in the guest display alongside the host. You can revoke any player at any time.
									{live.mode === "screen" && " Pointer control is mapped to the guest display; use Share guest display for accurate pointer positions."}
								</p>
								<ul className="flex flex-col gap-1.5">
									{control.pending.map((viewerId, index) => (
										<li key={viewerId} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line/60 bg-bg/40 px-2.5 py-1.5">
											<span className="min-w-0 text-[12.5px] font-medium text-fg">
												Viewer <code className="font-mono break-all" title={viewerId}>{shortViewerId(viewerId)}</code> requests control
											</span>
											<div className="flex flex-none flex-wrap items-center gap-2">
												<button
													id={index === 0 ? "wire-allow-control" : undefined}
													type="button"
													className="btn btn-primary btn-sm"
													onClick={() => host?.approveControl(viewerId)}
												>
													Allow control
												</button>
												<button
													id={index === 0 ? "wire-deny-control" : undefined}
													type="button"
													className="btn btn-sm"
													onClick={() => host?.denyControl(viewerId)}
												>
													Deny
												</button>
											</div>
										</li>
									))}
								</ul>
								{control.pending.length > 1 && (
									<div className="flex flex-wrap items-center gap-2">
										<button id="wire-allow-all" type="button" className="btn btn-primary btn-sm" onClick={() => host?.approveControl()}>Allow all</button>
										<button id="wire-deny-all" type="button" className="btn btn-sm" onClick={() => host?.denyControl()}>Deny all</button>
									</div>
								)}
							</div>
						)}

						{control.controllers.length === 0 && control.pending.length === 0 && (
							<p id="wire-control-idle" className="rounded-lg border border-line bg-surface px-3 py-2 text-[11.5px] leading-snug text-muted">
								Viewers are read-only until you approve them as players.
							</p>
						)}

						{terminal.active ? (
							<div id="wire-terminal-active" role="status" aria-live="polite" className="flex flex-wrap items-start justify-between gap-2 rounded-lg border border-warn/35 bg-warn/10 px-3 py-2.5">
								<div className="flex min-w-0 flex-1 items-start gap-2">
									<span className="mt-1.5 h-1.5 w-1.5 flex-none animate-pulse rounded-full bg-warn" aria-hidden="true" />
									<div className="min-w-0">
										<div className="text-[12.5px] font-medium text-fg">
											Viewer <code className="font-mono break-all" title={terminal.active}>{shortViewerId(terminal.active)}</code> has a terminal
										</div>
										<p className="mt-0.5 text-[11.5px] leading-snug text-muted">
											They have a separate guest shell (user account). Close it to end their session.
										</p>
									</div>
								</div>
								<button id="wire-terminal-revoke" type="button" className="btn btn-danger btn-sm flex-none" onClick={() => host?.revokeTerminal()}>Close terminal</button>
							</div>
						) : terminal.pending ? (
							<div id="wire-terminal-request" role="group" aria-label="Terminal access request" className="flex flex-wrap items-start justify-between gap-2 rounded-lg border border-warn/30 bg-warn/8 px-3 py-2.5">
								<div className="min-w-0 flex-1">
									<div className="text-[12.5px] font-medium text-fg">
										Viewer <code className="font-mono break-all" title={terminal.pending}>{shortViewerId(terminal.pending)}</code> requests terminal access
									</div>
									<p className="mt-0.5 text-[11.5px] leading-snug text-muted">
										They will get a new shell in the guest (separate from your terminal). Close the terminal at any time.
									</p>
								</div>
								<div className="flex flex-none flex-wrap items-center gap-2">
									<button id="wire-terminal-allow" type="button" className="btn btn-primary btn-sm" onClick={() => host?.approveTerminal(terminal.pending ?? undefined)}>Allow terminal</button>
									<button id="wire-terminal-deny" type="button" className="btn btn-sm" onClick={() => host?.denyTerminal(terminal.pending ?? undefined)}>Deny</button>
								</div>
							</div>
						) : (
							<p id="wire-terminal-idle" className="rounded-lg border border-line bg-surface px-3 py-2 text-[11.5px] leading-snug text-muted">
								Viewers can request a guest terminal.
							</p>
						)}

						{live.signalKind === "broadcast" && (
							<p id="wire-local-note" className="rounded-lg border border-warn/25 bg-warn/8 px-3 py-2 text-[12px] leading-snug text-muted">
								No Wire signal server is configured: this link works only in another tab of this browser. Set <code className="font-mono text-fg">KW_WIRE</code> at build time or add <code className="font-mono text-fg">?wireSignal=wss://…</code> to the page URL for viewers on other devices.
							</p>
						)}

						<div className="flex flex-wrap items-center gap-2 pt-1">
							<button id="wire-stop" type="button" className="btn btn-danger" onClick={stopHost}>Stop sharing</button>
						</div>
					</section>
				) : (
					<section className="flex flex-col gap-3" aria-label="Start sharing">
						{phase === "error" && error && (
							<div id="wire-error" role="alert" className="rounded-lg border border-err/30 bg-err/10 px-3 py-2.5 text-[12.5px] leading-snug text-fg">
								{error}
							</div>
						)}
						{notice && phase !== "error" && (
							<div id="wire-notice" role="status" className="rounded-lg border border-line bg-surface px-3 py-2.5 text-[12.5px] leading-snug text-muted">
								{notice}
							</div>
						)}
						<div className="flex flex-col gap-2">
							<button id="wire-start-screen" type="button" className="btn btn-primary w-full sm:w-auto" disabled={phase === "starting"} onClick={() => void start("screen")}>
								<DisplayIcon size={14} />
								{phase === "starting" && mode === "screen" ? "Starting screen capture…" : "Share screen or tab"}
							</button>
							<button id="wire-start-display" type="button" className="btn w-full sm:w-auto" disabled={phase === "starting"} onClick={() => void start("display")}>
								<DesktopIcon size={14} />
								{phase === "starting" && mode === "display" ? "Starting display capture…" : "Share guest display"}
							</button>
						</div>
						<p className="text-[11.5px] leading-relaxed text-faint">
							<strong className="font-medium text-muted">Share screen or tab</strong> captures the tab, window or screen you pick, including the desktop and guest.{" "}
							<strong className="font-medium text-muted">Share guest display</strong> captures only the guest's <code className="font-mono">/dev/fb0</code> display; a program that uses the display must be running.
						</p>
						<p className="text-[11.5px] leading-relaxed text-faint">
							Viewers receive a video stream over WebRTC. They are read-only unless you approve a control request or terminal access (a separate guest shell in its own user account); they never get your files or desktop outside the guest. No local preview is shown here, to avoid a hall of mirrors.
						</p>
					</section>
				)}
			</div>
		</div>
	);
}
