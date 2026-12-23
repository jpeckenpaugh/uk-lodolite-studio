// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
// Wire (wire.ts, components/Wire.tsx): share this session with viewers over
// WebRTC; they watch read-only. Pinned in the Dock by default (pins.ts).
// Its name, chrome icon and key are its window's (wire.ts WIRE).
import { WIRE, WIRE_WIN, openWire } from "../../wire.ts";
import type { PageApp } from "../types.ts";

export default {
	kind: "page",
	...WIRE,
	desc: "Share this session with viewers: screen, tab or guest display over WebRTC (read-only)",
	win: WIRE_WIN,
	// A display casting a signal, as WireIcon.
	icon: { svg: '<g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4M9.2 11.8a4 4 0 0 1 5.6 0M10.8 13.4a1.7 1.7 0 0 1 2.4 0"/></g>' },
	colors: ["#7c3aed", "#2e1065"],
	open: openWire,
} satisfies PageApp;
