// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
// QR codes for Wire's share link: encodes the text with uqr and renders a
// crisp, self-contained SVG (black modules on white, quiet-zone border,
// crispEdges, explicit pixel size and viewBox). The text is never embedded in
// the SVG, so the markup is safe to put in dangerouslySetInnerHTML.

import { encode } from "uqr";

/** Render a QR code for `value` as a standalone SVG string. */
export function qrSvg(value: string, opts: { size?: number; ecc?: "L" | "M" | "Q" | "H"; border?: number } = {}): string {
	const { size = 128, ecc = "M", border = 4 } = opts;
	const { data, size: modules } = encode(value, { ecc, border });
	let path = "";
	for (let y = 0; y < modules; y++) {
		const row = data[y]!;
		for (let x = 0; x < modules; x++) {
			if (row[x]) path += `M${x},${y}h1v1h-1z`;
		}
	}
	return (
		`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${modules} ${modules}" shape-rendering="crispEdges">` +
		`<rect width="${modules}" height="${modules}" fill="#ffffff"/>` +
		`<path fill="#000000" d="${path}"/>` +
		`</svg>`
	);
}
