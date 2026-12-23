// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
// The standalone Wire viewer page (entry.ts routes ?wire=<room> and
// /wire?room=<room> here, without booting the desktop or kernel): a dark
// full-viewport page with the Wire brand, "Watching session <room>", a
// status pill ("Waiting for host…", "Connected", "Host ended the session",
// "Disconnected/reconnecting…"), a read-only video element (autoPlay,
// playsInline, muted), a fullscreen button and a read-only note. ViewerSession
// (wire/viewer.ts) handles signaling, WebRTC and reconnecting; Reconnect
// calls session.retry().
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { FullscreenIcon, WireIcon } from "./components/icons.tsx";
import { startViewerSession, type ViewerSession, type ViewerSnapshot } from "./wire/viewer.ts";

const dot: Record<ViewerSnapshot["phase"], string> = {
	waiting: "bg-warn",
	connected: "bg-ok",
	ended: "bg-faint",
	disconnected: "bg-err animate-pulse",
	error: "bg-err",
};

function WireViewer({ room }: { room: string }) {
	const [session, setSession] = useState<ViewerSession | null>(null);
	const [snap, setSnap] = useState<ViewerSnapshot | null>(null);
	const [fullscreen, setFullscreen] = useState(false);
	const frame = useRef<HTMLDivElement>(null);
	const video = useRef<HTMLVideoElement>(null);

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

	const phase = snap?.phase ?? "waiting";
	const status = snap?.status ?? "Waiting for host…";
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

			<main className="relative min-h-0 flex-1 bg-black">
				<video id="wire-viewer-video" ref={video} className="h-full w-full bg-black object-contain" autoPlay playsInline muted />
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
				<span>You are watching read-only. Your keyboard and mouse are not sent to the host.</span>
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
