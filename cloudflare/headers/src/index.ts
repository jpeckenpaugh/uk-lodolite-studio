// Adds COOP/COEP to the GitHub Pages responses for uk.lodolite.studio so the
// page is cross-origin isolated (SharedArrayBuffer, Worker mode, multi-CPU).
// The upstream fetch goes to the origin configured for the route (GitHub
// Pages); only headers are changed, bodies stream through untouched (Range
// responses included).

export default {
	async fetch(request: Request): Promise<Response> {
		const upstream = await fetch(request);
		if (upstream.webSocket) return upstream;
		const headers = new Headers(upstream.headers);
		headers.set("cross-origin-opener-policy", "same-origin");
		headers.set("cross-origin-embedder-policy", "require-corp");
		return new Response(upstream.body, {
			status: upstream.status,
			statusText: upstream.statusText,
			headers,
		});
	},
} satisfies ExportedHandler;
