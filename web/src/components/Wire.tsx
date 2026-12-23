// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
// The Wire window's body (wire.ts opens the window, wm.ts draws its frame):
// - Idle/error: explains Wire and offers "Share screen or tab"
//   (#wire-start-screen, getDisplayMedia) and "Share guest display"
//   (#wire-start-display, the guest's #fb canvas). Errors show a friendly
//   message (#wire-error) and the same buttons retry.
// - Live: sharing mode, room id, the share link (#wire-link) with a Copy
//   link button (#wire-copy, clipboard with a select/execCommand fallback),
//   viewer count (#wire-viewers), signaling mode and status (#wire-status),
//   and Stop sharing (#wire-stop). No local preview (avoids a hall of
//   mirrors); viewers get the read-only stream through wire/host.ts.
// Unmounting (closing the window) stops the host session and its capture.
import { useEffect, useRef, useState } from "react";
import { captureGuestDisplay, captureScreen } from "../wire/capture.ts";
import { startHostSession, type HostSession, type HostSnapshot } from "../wire/host.ts";
import type { CaptureMode } from "../wire/types.ts";
import { CheckIcon, CopyIcon, DesktopIcon, DisplayIcon, WireIcon } from "./icons.tsx";

type Phase = "idle" | "starting" | "live" | "error";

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
							Share this session with viewers. They watch read-only in their browser and cannot control the guest.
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
							Viewers receive a read-only video stream over WebRTC. They cannot control the guest or your files. No local preview is shown here, to avoid a hall of mirrors.
						</p>
					</section>
				)}
			</div>
		</div>
	);
}
