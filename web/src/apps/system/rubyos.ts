// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
// RubyOS: a page app (rubyos.tsx) that opens another RubyOS window on the
// real desktop, each with its own guest, Wire room and QR code. Pinned in
// the Dock by default (pins.ts); its windows carry meta.id "rubyos-window",
// so the pinned tile opens a new window each time and each open window gets
// its own Dock tile.
import { openRubyOS, RUBYOS_APP } from "../../rubyos.tsx";
import type { PageApp } from "../types.ts";

export default {
	kind: "page",
	...RUBYOS_APP,
	desc: "Open another RubyOS window (its own guest, Wire room and QR)",
	// A pink gem, as the RubyOS icon.
	icon: { svg: '<path d="M7 4h10l4 5-9 11L3 9l4-5Zm1.2 2L6.2 9H9l1-3H8.2Zm2.2 0L9.4 9h3.6L13 6h-1Zm4 0L17 9h2.8l-1.8-3h-2.6ZM5.2 11l5.6 6.8L8.8 11H5.2Zm5.4 0 1.4 5.6 1.4-5.6h-2.8Zm5.2 0-2 6.8L18.8 11h-3Z"/>' },
	open: openRubyOS,
} satisfies PageApp;
