// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
// The QR helper (src/wire/qr.ts) under plain Node: a standalone SVG, sized,
// crisp, deterministic, with a quiet zone and the right module count.
//
//   node --test web/test/qr.test.ts

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { encode } from "uqr";
import { qrSvg } from "../src/wire/qr.ts";

const LINK = "https://uk.lodolite.studio/?wire=33ad82e613de";
const viewBox = (svg: string): number => {
	const m = /viewBox="0 0 (\d+) (\d+)"/.exec(svg);
	assert.ok(m, "svg has a square viewBox");
	assert.equal(m[1], m[2]);
	return Number(m[1]);
};

describe("qrSvg", () => {
	test("renders a self-contained SVG with white background, black modules and explicit size", () => {
		const svg = qrSvg(LINK);
		assert.ok(svg.startsWith("<svg "));
		assert.ok(svg.endsWith("</svg>"));
		assert.match(svg, /xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
		assert.match(svg, /shape-rendering="crispEdges"/);
		assert.match(svg, /width="128"/);
		assert.match(svg, /height="128"/);
		assert.match(svg, /<rect [^>]*fill="#ffffff"/);
		assert.match(svg, /<path [^>]*fill="#000000"[^>]*d="M\d+,\d+h1v1h-1z/);
		const custom = qrSvg(LINK, { size: 256 });
		assert.match(custom, /width="256"/);
		assert.match(custom, /height="256"/);
		assert.ok(!svg.includes(LINK), "the text is not embedded in the markup");
	});

	test("is deterministic and depends on the value", () => {
		assert.equal(qrSvg(LINK), qrSvg(LINK));
		const other = qrSvg("https://uk.lodolite.studio/?wire=ffffffffffff");
		assert.notEqual(qrSvg(LINK), other);
	});

	test("module count matches uqr's matrix and grows with the payload", () => {
		const short = viewBox(qrSvg("hi", { border: 0 }));
		const long = viewBox(qrSvg(LINK, { border: 0 }));
		assert.ok(long >= short);
		assert.ok(long > short, "a long URL needs more modules than a two-letter string");

		const ok = encode(LINK, { ecc: "M", border: 4 });
		assert.equal(viewBox(qrSvg(LINK)), ok.size);
		assert.equal(viewBox(qrSvg(LINK, { ecc: "H", border: 2 })), encode(LINK, { ecc: "H", border: 2 }).size);
		// A share link fits in a modest version, not a huge one.
		assert.ok(ok.version <= 10, `share link encoded at version ${ok.version}`);
	});

	test("includes a quiet-zone border by default", () => {
		const bordered = qrSvg(LINK);
		const bare = qrSvg(LINK, { border: 0 });
		assert.equal(viewBox(bordered), viewBox(bare) + 8, "default border is 4 modules on each side");
		assert.equal(viewBox(qrSvg(LINK, { border: 2 })), viewBox(bare) + 4);
		// The border is quiet: no black module sits within the first four rows or columns.
		const d = /<path [^>]* d="([^"]*)"/.exec(bordered)![1]!;
		assert.ok(!/M[0-3],/.test(d) && !/M\d+,[0-3]h/.test(d), "quiet zone is empty");
		assert.ok(/M4,4h/.test(d), "the finder pattern starts right after the border");
	});
});
