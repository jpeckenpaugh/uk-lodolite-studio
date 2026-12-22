// Adds COOP/COEP to the GitHub Pages responses for uk.lodolite.studio so the
// page is cross-origin isolated (SharedArrayBuffer, Worker mode, multi-CPU).
//
// The distro images need two fixes on this zone:
//  - GitHub Pages' ETag is size+mtime, so every deploy changes the ETag of a
//    content-addressed image while Cloudflare's edge still holds the old one;
//    the page's range reader then sees two ETags for one image (I/O errors).
//    The name carries the content hash, so use it as the ETag and cache the
//    response immutably in the browser.
//  - Cloudflare's default cache for .zip caches a full 200 response and answers
//    Range requests with it, which the page rejects ("server does not support
//    Range requests"). A per-request query on the upstream URL bypasses the
//    edge cache; the browser cache (force-cache in the SDK) still keeps the
//    ranges locally.

const DISTRO = /^\/(?:distros\/|kernels\/[a-z0-9.-]+\/distro\/)[a-z0-9]+-([0-9a-f]{16})\.(?:erofs|ext4)(?:\.v\d+)?(?:\.zip)?$/;

export default {
	async fetch(request: Request): Promise<Response> {
		const url = new URL(request.url);
		const m = DISTRO.exec(url.pathname);
		let upstream: Response;
		if (m) {
			const target = new URL(url);
			target.searchParams.set("__uk_nocache", crypto.randomUUID());
			const headers = new Headers(request.headers);
			// The browser may send If-Range with our synthetic ETag; the origin
			// has a different ETag and would answer 200 (full) instead of 206.
			headers.delete("if-range");
			upstream = await fetch(new Request(target, { method: request.method, headers }));
		} else {
			upstream = await fetch(request);
		}
		if (upstream.webSocket) return upstream;
		const headers = new Headers(upstream.headers);
		headers.set("cross-origin-opener-policy", "same-origin");
		headers.set("cross-origin-embedder-policy", "require-corp");
		if (m) {
			headers.set("etag", `"${m[1]}"`);
			headers.set("cache-control", "public, max-age=31536000, immutable");
			headers.delete("expires");
			headers.delete("last-modified");
			headers.set("cross-origin-resource-policy", "same-origin");
		}
		return new Response(upstream.body, {
			status: upstream.status,
			statusText: upstream.statusText,
			headers,
		});
	},
} satisfies ExportedHandler;
