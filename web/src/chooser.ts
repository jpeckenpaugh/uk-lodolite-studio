// The first-load chooser for a multi-kernel catalog (entry.ts). Plain DOM so
// it runs before the app bundle; the selection is written to localStorage and
// to ?kernel=&distro=, then the page reloads into the app.

interface CatalogDistro { name: string; label: string; url: string; size: number; imageId?: string }
interface CatalogKernel {
	id: string;
	label: string;
	status: string;
	note: string;
	defaultDistro: string;
	up: string;
	smp: string | null;
	distros: CatalogDistro[];
}

/** Kernel version from a catalog label ("Linux 7.3.8", "Linux 6.18.70"): newer first. */
const kernelVersion = (label: string): number => {
	const m = /(\d+)(?:\.(\d+))?/.exec(label);
	return m ? Number(m[1]) * 1_000_000 + Number(m[2] ?? 0) : 0;
};

const CSS = `
#kw-choose{position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center;padding:24px;
  background:radial-gradient(circle at 30% 20%,#1b2b4a 0,#0b1018 55%,#05070b 100%);color:#e8edf5;
  font:14px/1.45 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;overflow:auto}
#kw-choose .panel{width:min(820px,100%);background:#0f1622ee;border:1px solid #ffffff1f;border-radius:18px;
  box-shadow:0 30px 90px #000a;padding:28px}
#kw-choose h1{margin:0 0 4px;font-size:22px;letter-spacing:-.02em}
#kw-choose .sub{margin:0 0 20px;color:#9fb0c8;font-size:13px}
#kw-choose .kernels{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:14px}
#kw-choose .card{text-align:left;background:#131c2b;border:1px solid #ffffff1f;border-radius:14px;padding:16px;cursor:pointer;
  color:inherit;font:inherit;transition:border-color .12s,background .12s}
#kw-choose .card:hover{border-color:#6ea8ff88}
#kw-choose .card[aria-pressed="true"]{border-color:#6ea8ff;background:#16243b;box-shadow:0 0 0 1px #6ea8ff55 inset}
#kw-choose .card .top{display:flex;align-items:center;gap:8px;margin-bottom:4px}
#kw-choose .card .name{font-size:16px;font-weight:650;letter-spacing:-.01em}
#kw-choose .badge{font-size:10px;text-transform:uppercase;letter-spacing:.06em;padding:2px 7px;border-radius:999px;background:#ffffff14;color:#b9c7db}
#kw-choose .badge.exp{background:#f5a5242a;color:#ffc46b}
#kw-choose .card .note{color:#a9b8cc;font-size:12.5px;min-height:36px}
#kw-choose .card .meta{color:#7f90a8;font-size:11.5px;margin-top:8px}
#kw-choose .card .card-distros{display:flex;flex-wrap:wrap;gap:6px;margin-top:10px}
#kw-choose .card .card-distro{font-size:11.5px;color:#dbe6f5;background:#ffffff10;border:1px solid #ffffff1a;border-radius:999px;padding:2px 9px}
#kw-choose .distros{margin-top:18px}
#kw-choose .distros .label{font-size:11px;text-transform:uppercase;letter-spacing:.08em;color:#8fa1ba;margin-bottom:8px}
#kw-choose .chips{display:flex;flex-wrap:wrap;gap:8px}
#kw-choose .chip{background:#131c2b;border:1px solid #ffffff22;border-radius:999px;padding:7px 14px;color:#dbe6f5;cursor:pointer;font:inherit;font-size:13px}
#kw-choose .chip[aria-pressed="true"]{background:#1d3a63;border-color:#6ea8ff;color:#fff}
#kw-choose .foot{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:22px;flex-wrap:wrap}
#kw-choose label{display:flex;align-items:center;gap:7px;color:#a9b8cc;font-size:12.5px;cursor:pointer}
#kw-choose .go{background:#3b82f6;border:0;border-radius:10px;padding:11px 22px;color:#fff;font:inherit;font-weight:650;cursor:pointer}
#kw-choose .go:hover{background:#2f6fde}
#kw-choose .hint{color:#7f90a8;font-size:11.5px;margin-top:12px}
`;

export function showChooser(catalog: readonly CatalogKernel[], params: URLSearchParams): void {
	// The inline splash watchdog (index.html) reports a stall when KW.ui is
	// unset after 8 s; the chooser is not a stall.
	const kw = (window as unknown as { KW?: { started?: boolean; ui?: unknown } }).KW;
	if (kw) { kw.started = true; kw.ui = { onError() {} }; }
	const style = document.createElement("style");
	style.textContent = CSS;
	document.head.append(style);
	const kernels = [...catalog].sort((a, b) => kernelVersion(b.label) - kernelVersion(a.label) || a.label.localeCompare(b.label));
	const wanted = params.get("kernel");
	let kernel = kernels.find((k) => k.id === wanted) ?? kernels[0]!;
	const defaultDistro = (k: CatalogKernel) => (k.distros.some((d) => d.name === k.defaultDistro) ? k.defaultDistro : k.distros[0]?.name ?? "none");
	const wantedDistro = params.get("distro");
	let distro = kernel.distros.some((d) => d.name === wantedDistro) ? wantedDistro! : defaultDistro(kernel);

	const root = document.getElementById("root") ?? document.body;
	root.innerHTML = "";
	const wrap = document.createElement("div");
	wrap.id = "kw-choose";
	wrap.innerHTML = `<div class="panel" role="dialog" aria-modal="true" aria-labelledby="kw-choose-title">
		<h1 id="kw-choose-title">Choose a machine</h1>
		<p class="sub">Pick a kernel and a distro to boot. You can change this later with <code>?choose=1</code> or in Settings.</p>
		<div class="kernels" id="kw-kernels"></div>
		<div class="distros"><div class="label">Distro</div><div class="chips" id="kw-distros"></div></div>
		<div class="foot"><label><input type="checkbox" id="kw-remember" checked> Remember my choice on this browser</label>
		<button class="go" id="kw-go" type="button">Boot</button></div>
		<div class="hint" id="kw-hint"></div>
	</div>`;
	root.append(wrap);

	const kernelsEl = wrap.querySelector<HTMLDivElement>("#kw-kernels")!;
	const distrosEl = wrap.querySelector<HTMLDivElement>("#kw-distros")!;
	const hintEl = wrap.querySelector<HTMLDivElement>("#kw-hint")!;
	const mb = (n: number) => `${(n / 1048576).toFixed(1)} MiB`;

	const render = (): void => {
		kernelsEl.innerHTML = "";
		for (const k of kernels) {
			const btn = document.createElement("button");
			btn.type = "button";
			btn.className = "card";
			btn.setAttribute("aria-pressed", String(k.id === kernel.id));
			btn.innerHTML = `<div class="top"><span class="name"></span><span class="badge"></span></div>
				<div class="note"></div>
				<div class="card-distros"></div>
				<div class="meta"></div>`;
			btn.querySelector(".name")!.textContent = k.label;
			const badge = btn.querySelector<HTMLSpanElement>(".badge")!;
			badge.textContent = k.status;
			if (k.status !== "stable") badge.classList.add("exp");
			btn.querySelector(".note")!.textContent = k.note;
			const distrosRow = btn.querySelector<HTMLDivElement>(".card-distros")!;
			if (k.distros.length) {
				for (const d of k.distros) {
					const tag = document.createElement("span");
					tag.className = "card-distro";
					tag.textContent = d.label;
					distrosRow.append(tag);
				}
			} else {
				const tag = document.createElement("span");
				tag.className = "card-distro";
				tag.textContent = "base shell";
				distrosRow.append(tag);
			}
			btn.querySelector(".meta")!.textContent = k.smp ? "UP + SMP" : "UP only";
			btn.addEventListener("click", () => {
				kernel = k;
				if (!k.distros.some((d) => d.name === distro)) distro = defaultDistro(k);
				render();
			});
			kernelsEl.append(btn);
		}
		distrosEl.innerHTML = "";
		for (const d of kernel.distros) {
			const chip = document.createElement("button");
			chip.type = "button";
			chip.className = "chip";
			chip.setAttribute("aria-pressed", String(d.name === distro));
			chip.textContent = `${d.label} · ${mb(d.size)}`;
			chip.addEventListener("click", () => { distro = d.name; render(); });
			distrosEl.append(chip);
		}
		const sel = kernel.distros.find((d) => d.name === distro);
		hintEl.textContent = sel ? `${kernel.label} + ${sel.label} — boots at ${location.host}.` : `${kernel.label} — base shell only.`;
	};
	render();

	wrap.querySelector<HTMLButtonElement>("#kw-go")!.addEventListener("click", () => {
		const remember = wrap.querySelector<HTMLInputElement>("#kw-remember")!.checked;
		try {
			if (remember) localStorage.setItem("kw.kernel", kernel.id);
			else localStorage.removeItem("kw.kernel");
		} catch { /* storage blocked: URL carries the choice */ }
		const next = new URL(location.href);
		next.searchParams.set("kernel", kernel.id);
		if (kernel.distros.some((d) => d.name === distro)) next.searchParams.set("distro", distro);
		else next.searchParams.delete("distro");
		next.searchParams.delete("choose");
		next.searchParams.delete("boot");
		location.href = next.href;
	});
}
