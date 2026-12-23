// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
// The standalone Wire viewer page (entry.ts routes ?wire=<room> and
// /wire?room=<room> here, without booting the desktop or kernel): a dark
// full-viewport page with the Wire brand, "Watching session <room>", a
// status pill ("Waiting for host…", "Connected", "Host ended the session",
// "Disconnected/reconnecting…"), a read-only video element (autoPlay,
// playsInline, muted), a fullscreen button, a remote-control bar
// (#wire-viewer-control-status, #wire-viewer-control, #wire-viewer-release)
// and a footer note. ViewerSession (wire/viewer.ts) handles signaling,
// WebRTC, reconnecting and control/input; Reconnect calls session.retry().
// While control.phase is "granted" the bar offers Release control and the
// video captures keyboard, tablet-pointer or locked-mouse input through
// wire/pointer.ts (detached and released on revoke, disconnect or unmount).
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { FullscreenIcon, WireIcon } from "./components/icons.tsx";
import { attachViewerInput } from "./wire/pointer.ts";
import { startViewerSession, type ViewerSession, type ViewerSnapshot } from "./wire/viewer.ts";

const dot: Record<ViewerSnapshot["phase"], string> = {
	waiting: "bg-warn",
	connected: "bg-ok",
	ended: "bg-faint",
	disconnected: "bg-err animate-pulse",
	error: "bg-err",
};

const controlDot: Record<ViewerSnapshot["control"]["phase"], string> = {
	none: "bg-faint",
	requesting: "bg-warn animate-pulse",
	granted: "bg-ok",
	denied: "bg-err",
	revoked: "bg-warn",
};

function controlStatusText(control: { phase: ViewerSnapshot["control"]["phase"]; message?: string }): string {
	switch (control.phase) {
		case "requesting": return "Waiting for host approval…";
		case "granted": return "Control granted";
		case "denied": return control.message || "Control request denied.";
		case "revoked": return control.message || "Control was revoked.";
		default: return control.message || "Read-only";
	}
}

function WireViewer({ room }: { room: string }) {
	const [session, setSession] = useState<ViewerSession | null>(null);
	const [snap, setSnap] = useState<ViewerSnapshot | null>(null);
	const [fullscreen, setFullscreen] = useState(false);
	const [pointerLocked, setPointerLocked] = useState(false);
	const frame = useRef<HTMLDivElement>(null);
	const video = useRef<HTMLVideoElement>(null);

	const phase = snap?.phase ?? "waiting";
	const status = snap?.status ?? "Waiting for host…";
	const control: { phase: ViewerSnapshot["control"]["phase"]; message?: string } = snap?.control ?? { phase: "none" };
	const input: { keyboard: boolean; mouse: boolean; tablet: boolean } = snap?.input ?? { keyboard: false, mouse: false, tablet: false };
	const connected = phase === "connected";
	const granted = connected && control.phase === "granted";

	useEffect(() => {
		const s = startViewerSession({ room });
		setSession(s);
		setSnap(s.snapshot());
		const unsubscribe = s.subscribe(() => setSnap(s.snapshot()));
		return () => {
			unsubscribe();
			s.stop();
		};
	}, [room]);

	useEffect(() => {
		const v = video.current;
		if (!v) return;
		const stream = snap?.stream ?? null;
		if (v.srcObject !== stream) v.srcObject = stream;
		if (stream) {
			const p = v.play();
			if (p) p.catch(() => {});
		}
	}, [snap?.stream]);

	useEffect(() => {
		const onFullscreen = () => setFullscreen(!!document.fullscreenElement);
		document.addEventListener("fullscreenchange", onFullscreen);
		return () => document.removeEventListener("fullscreenchange", onFullscreen);
	}, []);

	// Capture viewer input only while the host has granted control; cleanup on
	// revoke, disconnect, room change or unmount releases keys/buttons and lock.
	useEffect(() => {
		const v = video.current;
		if (!session || !v || !granted) return;
		v.focus({ preventScroll: true });
		const detach = attachViewerInput({
			video: v,
			sink: session,
			tablet: input.tablet,
			mouse: input.mouse,
			onLockChange: setPointerLocked,
		});
		return () => {
			detach();
			setPointerLocked(false);
		};
	}, [session, granted, input.tablet, input.mouse]);

	const toggleFullscreen = (): void => {
		const el = frame.current;
		if (!el) return;
		if (document.fullscreenElement) {
			void document.exitFullscreen?.().catch(() => {});
		} else {
			void el.requestFullscreen?.().catch(() => {});
		}
	};

	const retry = (): void => {
		session?.retry();
		setSnap(session?.snapshot() ?? null);
	};

	const showOverlay = !snap?.stream || phase === "ended" || phase === "error";

	return (
		<div ref={frame} className="fixed inset-0 flex flex-col bg-bg font-sans text-fg">
			<header className="flex flex-none flex-wrap items-center gap-x-3 gap-y-2 border-b border-line bg-surface px-3 py-2 sm:px-4">
				<div className="flex min-w-0 items-center gap-2">
					<span className="grid h-8 w-8 flex-none place-items-center rounded-lg text-white" style={{ background: "linear-gradient(135deg, #7c3aed, #2e1065)" }} aria-hidden="true">
						<WireIcon size={16} />
					</span>
					<div className="min-w-0">
						<div className="flex min-w-0 items-baseline gap-2">
							<span className="text-[14px] font-semibold tracking-tight">Wire</span>
							<span className="truncate text-[12px] text-muted">
								Watching session <span className="font-mono text-fg">{room}</span>
							</span>
						</div>
					</div>
				</div>
				<div className="ml-auto flex min-w-0 items-center gap-2">
					<span id="wire-viewer-status" data-phase={phase} role="status" aria-live="polite" className="inline-flex min-w-0 items-center gap-1.5 rounded-full border border-line bg-bg px-2.5 py-1 text-[12px] text-muted">
						<span aria-hidden="true" className={`h-1.5 w-1.5 flex-none rounded-full ${dot[phase]}`} />
						<span className="truncate">{status}</span>
					</span>
					<button id="wire-viewer-fullscreen" type="button" className="btn btn-sm flex-none" onClick={toggleFullscreen} title={fullscreen ? "Exit fullscreen" : "Fullscreen"} aria-label={fullscreen ? "Exit fullscreen" : "Fullscreen"}>
						<FullscreenIcon on={fullscreen} />
					</button>
				</div>
			</header>

			<div id="wire-viewer-control-bar" className="flex flex-none flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line bg-surface px-3 py-2 text-[12px] sm:px-4">
				<span id="wire-viewer-control-status" data-phase={control.phase} role="status" aria-live="polite" className="inline-flex min-w-0 items-center gap-1.5 text-muted">
					<span aria-hidden="true" className={`h-1.5 w-1.5 flex-none rounded-full ${controlDot[control.phase]}`} />
					<span className="truncate">{controlStatusText(control)}</span>
				</span>
				{connected && (control.phase === "none" || control.phase === "denied" || control.phase === "revoked") && (
					<button id="wire-viewer-control" type="button" className="btn btn-sm flex-none" onClick={() => session?.requestControl()}>Request control</button>
				)}
				{connected && control.phase === "granted" && (
					<>
						<button id="wire-viewer-release" type="button" className="btn btn-sm flex-none" onClick={() => session?.releaseControl()}>Release control</button>
						<span id="wire-viewer-control-hint" className="min-w-0 text-[11.5px] text-muted">
							{input.tablet
								? "Move the pointer over the video and click to control."
								: input.mouse
									? pointerLocked
										? "Mouse captured. Press Esc to release the pointer."
										: "Click the video to capture the mouse."
									: "Keyboard controls the focused terminal; start a GUI app for mouse control."}
						</span>
					</>
				)}
			</div>

			<main className="relative min-h-0 flex-1 bg-black">
				<video
					id="wire-viewer-video" ref={video}
					className={`h-full w-full bg-black object-contain outline-none ${granted && (input.tablet || input.mouse) ? "touch-none select-none" : ""}`}
					style={granted && input.tablet ? { cursor: "none" } : undefined}
					tabIndex={0} autoPlay playsInline muted
				/>
				{showOverlay && (
					<div id="wire-viewer-overlay" className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/70 p-6 text-center">
						<WireIcon size={30} className="text-[#a78bfa]" />
						<p id="wire-viewer-message" className="max-w-[520px] text-[15px] font-medium break-words text-fg">
							{phase === "ended" ? "Host ended the session" : status}
						</p>
						{phase === "waiting" && (
							<p className="max-w-[380px] text-[12.5px] text-muted">
								The stream will start as soon as the host is sharing. Keep this tab open.
							</p>
						)}
						{phase === "ended" && (
							<p className="max-w-[380px] text-[12.5px] text-muted">
								The host stopped sharing. You can close this tab, or reconnect if they start again.
							</p>
						)}
						{phase === "disconnected" && (
							<p className="max-w-[380px] text-[12.5px] text-muted">
								Trying to reconnect to the host. Check your network or wait for the host to come back.
							</p>
						)}
						{(phase === "disconnected" || phase === "error" || phase === "ended") && (
							<button id="wire-viewer-retry" type="button" className="btn btn-sm" onClick={retry}>Reconnect</button>
						)}
					</div>
				)}
			</main>

			<footer className="flex flex-none flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-line bg-surface px-3 py-2 text-[11.5px] text-faint sm:px-4">
				<span>
					{granted
						? "You have control. The host can revoke it at any time."
						: "You are watching read-only. Your keyboard and mouse are not sent to the host."}
				</span>
				<span id="wire-viewer-signal" className="hidden sm:inline">
					{snap?.signalKind === "websocket" ? "WebSocket signaling" : snap?.signalKind === "broadcast" ? "Local signaling" : ""}
				</span>
			</footer>
		</div>
	);
}

/** Mount the standalone viewer for `room` into #root, replacing the page's splash. */
export function startWireViewer(room: string): void {
	const kw = (window as unknown as { KW?: { started?: boolean; ui?: unknown } }).KW;
	if (kw) {
		kw.started = true;
		if (!kw.ui) kw.ui = { onError() {} };
	}
	document.documentElement.setAttribute("data-theme", "dark");
	document.title = `Wire · ${room}`;
	const rootEl = document.getElementById("root");
	if (!rootEl) return;
	rootEl.replaceChildren();
	createRoot(rootEl).render(<WireViewer room={room} />);
}
