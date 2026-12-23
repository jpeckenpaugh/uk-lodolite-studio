// Page entry: with ?wire=<room> (or /wire?room=<room>) show the standalone
// read-only Wire viewer and stop here (no chooser, desktop, kernel or
// preflight). With ?host (empty or 1 to 4) show the RubyOS host dashboard
// (host.tsx): that many instances in iframes, each in its own Wire room.
// Otherwise: with a multi-kernel catalog (vendor/kernels; staged by
// pages.yml in production and usable locally in dev) and no kernel chosen yet
// (?kernel= or the saved choice), show the chooser first and load the app
// only after the user picks. ?choose=1 opens it again; ?boot=1 skips it. A
// single-kernel build (no catalog) loads the app directly, as before.
import { kernelCatalog } from "virtual:unkernel-kernel";

const params = new URLSearchParams(location.search);
const path = location.pathname.replace(/\/+$/, "");
const wireRoom = params.get("wire") || (path === "/wire" ? params.get("room") : null);
if (wireRoom && /^[A-Za-z0-9_-]{1,64}$/.test(wireRoom)) {
	const { startWireViewer } = await import("./wire-viewer.tsx");
	startWireViewer(wireRoom);
} else if (params.has("host") && (params.get("host") === "" || /^[1-4]$/.test(params.get("host") ?? ""))) {
	// Host dashboard: N RubyOS instances (1-4, default 3) in one tab, each in
	// an iframe sharing its guest display (?wirehost=1) with its own Wire room.
	const { startHostDashboard } = await import("./host.tsx");
	startHostDashboard();
} else {
	let saved: string | null = null;
	try { saved = localStorage.getItem("kw.kernel"); } catch { /* storage blocked */ }
	const hasChoice = params.has("kernel") || (!!saved && kernelCatalog.some((k) => k.id === saved));
	if (kernelCatalog.length > 1 && (params.get("choose") === "1" || (!hasChoice && params.get("boot") !== "1"))) {
		const { showChooser } = await import("./chooser.ts");
		showChooser(kernelCatalog, params);
	} else {
		await import("./main.tsx");
	}
}
