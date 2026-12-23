// Page entry: with ?wire=<room> (or /wire?room=<room>) show the standalone
// read-only Wire viewer and stop here (no chooser, desktop, kernel or
// preflight). With ?host (empty or 1 to 4) host RubyOS on the real page:
// default the URL to a catalog kernel with a rubyos image (preferring 4.19)
// and distro=rubyos when those are missing, write them back with
// history.replaceState so config.ts sees them, and skip the chooser; main.tsx
// then opens hostInstances - 1 extra RubyOS windows (rubyos.tsx). Otherwise:
// with a multi-kernel catalog (vendor/kernels; staged by pages.yml in
// production and usable locally in dev) and no kernel chosen yet (?kernel= or
// the saved choice), show the chooser first and load the app only after the
// user picks. ?choose=1 opens it again; ?boot=1 skips it. A single-kernel
// build (no catalog) loads the app directly, as before.
import { kernelCatalog } from "virtual:unkernel-kernel";

const params = new URLSearchParams(location.search);
const path = location.pathname.replace(/\/+$/, "");
const wireRoom = params.get("wire") || (path === "/wire" ? params.get("room") : null);
const hostParam = params.get("host");
const hostMode = params.has("host") && (hostParam === "" || /^[1-4]$/.test(hostParam ?? ""));
if (wireRoom && /^[A-Za-z0-9_-]{1,64}$/.test(wireRoom)) {
	const { startWireViewer } = await import("./wire-viewer.tsx");
	startWireViewer(wireRoom);
} else {
	if (hostMode) {
		let changed = false;
		if (!params.has("kernel") && kernelCatalog.length) {
			const ruby = kernelCatalog.filter((k) => k.distros.some((d) => d.name === "rubyos"));
			const pick =
				ruby.find((k) => /4\.19/.test(`${k.id} ${k.label} ${k.note}`)) ??
				ruby.find((k) => k.defaultDistro === "rubyos") ??
				ruby[0];
			if (pick) { params.set("kernel", pick.id); changed = true; }
		}
		if (!params.has("distro")) { params.set("distro", "rubyos"); changed = true; }
		if (changed) history.replaceState(history.state, "", `${location.pathname}?${params.toString()}${location.hash}`);
	}
	let saved: string | null = null;
	try { saved = localStorage.getItem("kw.kernel"); } catch { /* storage blocked */ }
	const hasChoice = hostMode || params.has("kernel") || (!!saved && kernelCatalog.some((k) => k.id === saved));
	if (!hostMode && kernelCatalog.length > 1 && (params.get("choose") === "1" || (!hasChoice && params.get("boot") !== "1"))) {
		const { showChooser } = await import("./chooser.ts");
		showChooser(kernelCatalog, params);
	} else {
		await import("./main.tsx");
	}
}
