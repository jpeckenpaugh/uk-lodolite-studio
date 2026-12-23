// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
// A QR code for the Wire sharing UI: a white rounded tile (so it scans on the
// dark page) around the SVG from qrSvg().

import { qrSvg } from "../wire/qr.ts";

export function QrCode({
	value,
	size = 128,
	className,
	title = "QR code for the share link",
}: {
	value: string;
	size?: number;
	className?: string;
	title?: string;
}) {
	return (
		<div
			className={className}
			data-qr={value}
			role="img"
			aria-label={title}
			title={title}
			style={{ display: "inline-block", padding: 8, background: "#ffffff", borderRadius: 12, lineHeight: 0 }}
			dangerouslySetInnerHTML={{ __html: qrSvg(value, { size }) }}
		/>
	);
}
