// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
// The Wire viewer's guest terminal (wire-viewer.tsx): mounts a WTerm into the
// viewer's terminal panel and bridges it to the ViewerSession. Viewer keys
// arrive through WTerm's onData (strings) or onBinary (raw mouse bytes) and
// go to session.sendTerminalInput; the terminal's grid size on init/fit is
// sent with session.resizeTerminal. The host's pty output comes back through
// session.onTerminalData and is written with write(). The standalone viewer
// imports this module lazily from its own chunk, so WTerm's stylesheet is
// imported here too.
import { WTerm } from "@wterm/dom";
import "@wterm/dom/src/terminal.css";

export interface ViewerTerminalOptions {
	cols?: number;
	rows?: number;
	onData: (data: string) => void;
	onResize: (cols: number, rows: number) => void;
	onBinary?: (data: Uint8Array) => void;
}

export interface ViewerTerminalView {
	write(data: Uint8Array | string): void;
	focus(): void;
	dispose(): void;
}

const THEME_VARS: ReadonlyArray<readonly [string, string]> = [
	["--term-font-family", "var(--font-mono)"],
	["--term-font-size", "13px"],
	["--term-row-height", "16px"],
	["--term-bg", "#000"],
	["--term-fg", "#ededed"],
	["--term-cursor", "#ededed"],
];

function applyTheme(el: HTMLElement): void {
	for (const [name, value] of THEME_VARS) el.style.setProperty(name, value);
}

/** Mount a WTerm on `el` for the viewer; rejects if WTerm fails to start. */
export async function createViewerTerminal(el: HTMLElement, opts: ViewerTerminalOptions): Promise<ViewerTerminalView> {
	const term = new WTerm(el, {
		scrollbackLines: 5000,
		cursorBlink: true,
		renderer: "dom",
		cols: opts.cols ?? 100,
		rows: opts.rows ?? 30,
		onData: opts.onData,
		onResize: opts.onResize,
		onBinary: opts.onBinary,
	});
	applyTheme(el);
	let disposed = false;
	try {
		await term.init();
		// init() measures a row and overwrites --term-row-height; the theme's
		// font and row height are what the grid should use.
		applyTheme(el);
		if (disposed) {
			term.destroy();
			throw new Error("The terminal was closed while starting.");
		}
		term.fit();
		term.focus();
	} catch (e) {
		if (!disposed) {
			disposed = true;
			try { term.destroy(); } catch { /* already failed */ }
		}
		throw e;
	}
	return {
		write(data: Uint8Array | string): void {
			if (!disposed) term.write(data);
		},
		focus(): void {
			if (!disposed) term.focus();
		},
		dispose(): void {
			if (disposed) return;
			disposed = true;
			term.destroy();
		},
	};
}
