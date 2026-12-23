// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
// The Wire window (components/Wire.tsx is its body): share this session
// with viewers over WebRTC (wire/host.ts), read-only for them. A singleton
// desktop window (wm.ts), opened from its launcher app (apps/system/wire.ts)
// and pinned in the Dock by default (pins.ts).
//
// It deliberately does not call hideDisplay(): the guest's display canvas
// (#fb) must stay alive for the "Share guest display" capture mode. Closing
// the window unmounts Wire.tsx, whose cleanup stops the host session.
import { createElement } from "react";
import type { AppMeta } from "./apps/types.ts";
import { Wire } from "./components/Wire.tsx";
import { WireIcon } from "./components/icons.tsx";
import { wm, wm$ } from "./wm.ts";

/** The window's WM id (its body's root is #wire). */
export const WIRE_WIN = "wire";
/** Its Dock tile's element id while it is open. */
const WIRE_DOCK = "dock-wire";
/** The window's descriptor (wm.ts meta), and the Wire page app's (apps/system/wire.ts). */
export const WIRE: AppMeta = { id: "wire", title: "Wire", glyph: WireIcon, cmd: "wire" };

/** Its first geometry: about 560x480, centred where the workspace is measured. */
function firstGeom(): { w: number; h: number; x?: number; y?: number } {
	const { area } = wm$.get();
	if (!area.w || !area.h) return { w: 560, h: 480 };
	const w = Math.min(560, Math.max(320, area.w - 16));
	const h = Math.min(480, Math.max(320, area.h - 16));
	return { w, h, x: Math.max(0, Math.round((area.w - w) / 2)), y: Math.max(0, Math.round((area.h - h) / 2)) };
}

/** Open the Wire window, or show and focus it where it is. */
export function openWire(): void {
	if (wm.get(WIRE_WIN)) {
		wm.focus(WIRE_WIN);
		return;
	}
	wm.open({
		id: WIRE_WIN, meta: WIRE, dockId: WIRE_DOCK, minW: 320, minH: 320, ...firstGeom(),
		content: createElement(Wire, { id: WIRE_WIN }),
	});
}
