// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
// A QR code for the Wire sharing UI: a white rounded tile (so it scans on the
// dark page) around the SVG from qrSvg().
//
// On a phone-sized viewport (max-width: 640px) the code is drawn larger —
// about 55% of the viewport width (clamped 180 to 280 px), or `mobileSize`
// when given — so it is easy to scan from another phone's camera.
import { useSyncExternalStore } from "react";
import { qrSvg } from "../wire/qr.ts";

const MOBILE_QUERY = "(max-width: 640px)";
const noop = (): void => {};
const subscribeMobile = (onChange: () => void): (() => void) => {
	if (typeof matchMedia !== "function") return noop;
	const mq = matchMedia(MOBILE_QUERY);
	mq.addEventListener("change", onChange);
	return () => mq.removeEventListener("change", onChange);
};
const isMobile = (): boolean => typeof matchMedia === "function" && matchMedia(MOBILE_QUERY).matches;
const viewportWidth = (): number => (typeof window !== "undefined" && window.innerWidth ? window.innerWidth : 390);
/** The QR size to draw on a phone viewport: ~55% of the width, at least 180 and at most 280 px. */
const mobileQrSize = (): number => Math.round(Math.max(180, Math.min(280, viewportWidth() * 0.55)));

export function QrCode({
	value,
	size = 128,
	mobileSize,
	className,
	title = "QR code for the share link",
}: {
	value: string;
	size?: number;
	/** Size on a phone-sized viewport (default: ~55% of the viewport width, 180-280 px). */
	mobileSize?: number;
	className?: string;
	title?: string;
}) {
	const mobile = useSyncExternalStore(subscribeMobile, isMobile, () => false);
	const px = mobile ? (mobileSize !== undefined ? mobileSize : mobileQrSize()) : size;
	return (
		<div
			className={className}
			data-qr={value}
			data-qr-size={px}
			role="img"
			aria-label={title}
			title={title}
			style={{ display: "inline-block", padding: 8, background: "#ffffff", borderRadius: 12, lineHeight: 0 }}
			dangerouslySetInnerHTML={{ __html: qrSvg(value, { size: px }) }}
		/>
	);
}
