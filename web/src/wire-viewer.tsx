// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
// The standalone Wire viewer page (entry.ts routes ?wire=<room> and
// /wire?room=<room> here, without booting the desktop or kernel): a dark
// full-viewport page with one top bar holding the Wire brand, session id,
// connection status, access/control/terminal notices and buttons, signaling
// kind and fullscreen button. Below it is the host's video, or the guest
// terminal panel while terminal.phase is "granted". ViewerSession
// (wire/viewer.ts) handles signaling, WebRTC, reconnecting, control and
// terminal access; Reconnect calls session.retry().
// While control.phase is "granted" the viewer is a player: the top bar offers
// Release control and the video captures keyboard, tablet-pointer or
// locked-mouse input through wire/pointer.ts (detached and released on
// revoke, disconnect or unmount). Players share control with the host and
// other approved players, so they can move/click/type at the same time.
// Terminal access is separate: the top bar shows Request terminal / Back to
// video and the terminal panel runs WTerm through wire/terminal.ts with
// output from session.onTerminalData and input via session.sendTerminalInput;
// closing or losing the grant disposes it.
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { FullscreenIcon, WireIcon } from "./components/icons.tsx";
import { attachViewerInput } from "./wire/pointer.ts";
import { createViewerTerminal, type ViewerTerminalView } from "./wire/terminal.ts";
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

type TerminalPhase = "none" | "requesting" | "granted" | "denied" | "revoked" | "ended" | "error";

interface TerminalState {
	phase: TerminalPhase;
	message?: string;
	cols?: number;
	rows?: number;
}

const terminalDot: Record<TerminalPhase, string> = {
	none: "bg-faint",
	requesting: "bg-warn animate-pulse",
	granted: "bg-ok",
	denied: "bg-err",
	revoked: "bg-warn",
	ended: "bg-faint",
	error: "bg-err",
};

const PILL = "inline-flex flex-none items-center gap-1.5 rounded-full border border-line bg-bg px-2 py-0.5 text-[11.5px] text-muted";

function controlLabel(control: { phase: ViewerSnapshot["control"]["phase"]; message?: string }): string | null {
	switch (control.phase) {
		case "requesting": return "Requesting to play";
		case "granted": return "You're a player";
		case "denied": return "Play request denied";
		case "revoked": return "Player access revoked";
		default: return null;
	}
}

function terminalLabel(terminal: TerminalState): string | null {
	switch (terminal.phase) {
		case "requesting": return "Terminal requested";
		case "granted": return "Terminal connected";
		case "denied": return "Terminal denied";
		case "revoked": return "Terminal revoked";
		case "ended": return "Terminal ended";
		case "error": return "Terminal error";
		default: return null;
	}
}

function WireViewer({ room }: { room: string }) {
	const [session, setSession] = useState<ViewerSession | null>(null);
	const [snap, setSnap] = useState<ViewerSnapshot | null>(null);
	const [fullscreen, setFullscreen] = useState(false);
	const [pointerLocked, setPointerLocked] = useState(false);
	const [termError, setTermError] = useState<string | null>(null);
	const frame = useRef<HTMLDivElement>(null);
	const video = useRef<HTMLVideoElement>(null);
	const termEl = useRef<HTMLDivElement>(null);
	const termView = useRef<ViewerTerminalView | null>(null);

	const phase = snap?.phase ?? "waiting";
	const status = snap?.status ?? "Waiting for host…";
	const control: { phase: ViewerSnapshot["control"]["phase"]; message?: string } = snap?.control ?? { phase: "none" };
	const input: { keyboard: boolean; mouse: boolean; tablet: boolean } = snap?.input ?? { keyboard: false, mouse: false, tablet: false };
	const terminal: TerminalState = snap?.terminal ?? { phase: "none" };
	const connected = phase === "connected";
	const granted = connected && control.phase === "granted";
	const terminalOpen = terminal.phase === "granted";
	const readOnly = !granted && !terminalOpen;
	const terminalOpenRef = useRef(terminalOpen);
	terminalOpenRef.current = terminalOpen;

	const controlHint = input.tablet
		? "Move the pointer over the video and click to play alongside the host."
		: input.mouse
			? pointerLocked
				? "Mouse captured. Press Esc to release the pointer."
				: "Click the video to capture the mouse."
			: "Keyboard controls the focused terminal; start a GUI app for mouse control.";
	const controlText = controlLabel(control);
	const terminalText = terminalLabel(terminal);
	const signalText = snap?.signalKind === "websocket" ? "WebSocket" : snap?.signalKind === "broadcast" ? "Local" : "";
	const signalTitle = snap?.signalKind === "websocket" ? "WebSocket signaling" : snap?.signalKind === "broadcast" ? "Local signaling" : undefined;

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
		// The guest terminal takes keyboard focus while its panel is open.
		if (!terminalOpenRef.current) v.focus({ preventScroll: true });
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

	// Mount WTerm only while the host has granted the viewer terminal; output
	// that arrives before init resolves is buffered and written after.
	useEffect(() => {
		const el = termEl.current;
		if (!session || !el || terminal.phase !== "granted") return;
		const cols = terminal.cols;
		const rows = terminal.rows;
		let cancelled = false;
		let view: ViewerTerminalView | null = null;
		const queue: Uint8Array[] = [];
		const decoder = new TextDecoder();
		setTermError(null);
		const unsubscribe = session.onTerminalData((chunk: Uint8Array) => {
			if (cancelled) return;
			if (view) view.write(chunk);
			else queue.push(chunk);
		});
		void (async () => {
			try {
				const created = await createViewerTerminal(el, {
					cols,
					rows,
					onData: (data) => session.sendTerminalInput(data),
					onResize: (c, r) => session.resizeTerminal(c, r),
					onBinary: (data) => session.sendTerminalInput(decoder.decode(data)),
				});
				if (cancelled) {
					created.dispose();
					return;
				}
				view = created;
				termView.current = created;
				for (const chunk of queue) created.write(chunk);
				queue.length = 0;
				created.focus();
			} catch (e) {
				if (cancelled) return;
				setTermError(e instanceof Error && e.message ? e.message : "Could not start the terminal.");
			}
		})();
		return () => {
			cancelled = true;
			queue.length = 0;
			unsubscribe();
			if (view) {
				if (termView.current === view) termView.current = null;
				view.dispose();
				view = null;
			}
		};
		// Recreate only when the grant or session changes, not on size updates.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [session, terminal.phase]);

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
			<header className="flex flex-none items-center gap-2 overflow-x-auto border-b border-line bg-surface px-3 py-2 whitespace-nowrap sm:px-4">
				<div className="flex min-w-0 flex-none items-center gap-2">
					<span className="grid h-7 w-7 flex-none place-items-center rounded-lg text-white" style={{ background: "linear-gradient(135deg, #7c3aed, #2e1065)" }} aria-hidden="true">
						<WireIcon size={14} />
					</span>
					<span className="text-[13.5px] font-semibold tracking-tight">Wire</span>
					<span className="max-w-[180px] truncate text-[11.5px] text-muted sm:max-w-[260px]">
						session <span className="font-mono text-fg">{room}</span>
					</span>
				</div>
				<div className="ml-auto flex flex-none items-center gap-1.5">
					<span id="wire-viewer-status" data-phase={phase} role="status" aria-live="polite" className={PILL} title={status}>
						<span aria-hidden="true" className={`h-1.5 w-1.5 flex-none rounded-full ${dot[phase]}`} />
						<span className="max-w-[180px] truncate">{status}</span>
					</span>
					{readOnly && <span id="wire-viewer-access" className={PILL}>Read-only</span>}
					{controlText && (
						<span
							id="wire-viewer-control-status" data-phase={control.phase} role="status" aria-live="polite"
							className={PILL} title={control.message ?? (granted ? controlHint : undefined)}
						>
							<span aria-hidden="true" className={`h-1.5 w-1.5 flex-none rounded-full ${controlDot[control.phase]}`} />
							{controlText}
						</span>
					)}
					{connected && (control.phase === "none" || control.phase === "denied" || control.phase === "revoked") && (
						<button id="wire-viewer-control" type="button" className="btn btn-sm flex-none" title="Ask the host to let you control the display alongside them" onClick={() => session?.requestControl()}>Request to play</button>
					)}
					{connected && control.phase === "granted" && (
						<button id="wire-viewer-release" type="button" className="btn btn-sm flex-none" title={controlHint} onClick={() => session?.releaseControl()}>Release control</button>
					)}
					{terminalText && (
						<span
							id="wire-viewer-terminal-status" data-phase={terminal.phase} role="status" aria-live="polite"
							className={PILL} title={termError ?? terminal.message}
						>
							<span aria-hidden="true" className={`h-1.5 w-1.5 flex-none rounded-full ${terminalDot[terminal.phase]}`} />
							{terminalText}
						</span>
					)}
					{connected && (terminal.phase === "none" || terminal.phase === "denied" || terminal.phase === "revoked" || terminal.phase === "ended" || terminal.phase === "error") && (
						<button id="wire-viewer-terminal" type="button" className="btn btn-sm flex-none" onClick={() => session?.requestTerminal()}>Request terminal</button>
					)}
					{terminalOpen && (
						<button id="wire-viewer-terminal-release" type="button" className="btn btn-sm flex-none" onClick={() => session?.releaseTerminal()}>Back to video</button>
					)}
					{signalText && (
						<span id="wire-viewer-signal" className="hidden flex-none text-[11px] text-faint lg:inline" title={signalTitle}>{signalText}</span>
					)}
					<button id="wire-viewer-fullscreen" type="button" className="btn btn-sm flex-none" onClick={toggleFullscreen} title={fullscreen ? "Exit fullscreen" : "Fullscreen"} aria-label={fullscreen ? "Exit fullscreen" : "Fullscreen"}>
						<FullscreenIcon on={fullscreen} />
					</button>
				</div>
			</header>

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

				{terminalOpen && (
					<section
						id="wire-viewer-terminal-panel"
						className="absolute inset-0 z-20 flex flex-col bg-black"
						onClick={(e) => { if (!(e.target instanceof Element && e.target.closest("button"))) termView.current?.focus(); }}
					>
						{termError && (
							<div id="wire-viewer-terminal-error" role="alert" className="flex-none border-b border-err/30 bg-err/10 px-3 py-2 text-[12px] leading-snug text-fg sm:px-4">
								{termError}
							</div>
						)}
						<div
							id="wire-viewer-terminal"
							ref={termEl}
							className="min-h-0 flex-1"
						/>
					</section>
				)}
			</main>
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
