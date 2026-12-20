import {
	createExecutionContext,
	env,
	fetchMock,
	SELF,
	waitOnExecutionContext,
} from "cloudflare:test";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import worker from "../src/index.js";

async function unitFetch(path, init) {
	const ctx = createExecutionContext();
	const response = await worker.fetch(
		new Request(`https://example.com${path}`, init),
		env,
		ctx,
	);
	await waitOnExecutionContext(ctx);
	return response;
}

describe("Pixiv proxy", () => {
	beforeAll(() => {
		fetchMock.activate();
		fetchMock.disableNetConnect();
	});

	afterEach(() => {
		fetchMock.assertNoPendingInterceptors();
	});

	it("shows usage information at the root path", async () => {
		const response = await unitFetch("/");

		expect(response.status).toBe(200);
		expect(response.headers.get("cache-control")).toBe("no-store");
		expect(await response.text()).toContain("Pixiv Proxy is running.");
	});

	it("handles CORS preflight requests for image routes", async () => {
		const response = await unitFetch("/img-original/img/2026/example.jpg", {
			method: "OPTIONS",
		});

		expect(response.status).toBe(204);
		expect(response.headers.get("access-control-allow-methods")).toBe(
			"GET, HEAD, OPTIONS",
		);
	});

	it("handles CORS preflight for API routes with full methods", async () => {
		const response = await unitFetch("/v1/illust/detail?illust_id=123", {
			method: "OPTIONS",
		});

		expect(response.status).toBe(204);
		expect(response.headers.get("access-control-allow-methods")).toContain(
			"POST",
		);
		expect(response.headers.get("access-control-allow-methods")).toContain(
			"DELETE",
		);
	});

	it("rejects unsupported methods for image routes", async () => {
		const response = await unitFetch("/img-original/img/2026/example.jpg", {
			method: "POST",
		});

		expect(response.status).toBe(405);
		expect(response.headers.get("allow")).toBe("GET, HEAD, OPTIONS");
		expect(response.headers.get("access-control-allow-methods")).toBe(
			"GET, HEAD, OPTIONS",
		);
	});

	it("rejects unsupported methods for API routes with API CORS methods", async () => {
		const response = await unitFetch("/v1/illust/detail?illust_id=123", {
			method: "TRACE",
		});

		expect(response.status).toBe(405);
		expect(response.headers.get("access-control-allow-methods")).toContain(
			"POST",
		);
	});

	it("rejects unapproved upstream hosts", async () => {
		const response = await unitFetch("/example.com/image.jpg");

		expect(response.status).toBe(403);
		expect(await response.text()).toBe("Blocked host");
	});

	it("rejects paths outside the short-link allowlist", async () => {
		const response = await unitFetch("/unrecognized/image.jpg");

		expect(response.status).toBe(403);
		expect(await response.text()).toBe("Unsupported Pixiv path");
	});

	it("rejects Object.prototype property names as host or path prefixes", async () => {
		const constructorRes = await unitFetch("/constructor/example.jpg");
		expect(constructorRes.status).toBe(403);
		expect(await constructorRes.text()).toBe("Unsupported Pixiv path");

		const protoRes = await unitFetch("/__proto__/example.jpg");
		expect(protoRes.status).toBe(403);
		expect(await protoRes.text()).toBe("Unsupported Pixiv path");
	});

	it("rejects nested encoded path separators", async () => {
		const response = await unitFetch(
			"/img-original/%252fprivate/example.jpg",
		);

		expect(response.status).toBe(400);
		expect(await response.text()).toBe("Invalid path");
	});

	it("rejects files with unsupported extensions", async () => {
		const response = await unitFetch("/img-original/img/2026/example.txt");

		expect(response.status).toBe(403);
		expect(await response.text()).toBe("Unsupported file type");
	});

	it("proxies images with allowlisted headers, Referer injection, and caching", async () => {
		fetchMock
			.get("https://i.pximg.net")
			.intercept({
				path: "/img-original/img/2026/example.jpg",
				headers: (headers) =>
					headers.referer === "https://www.pixiv.net/" &&
					headers.range === "bytes=0-10" &&
					!("cookie" in headers) &&
					!("authorization" in headers),
			})
			.reply(206, "image-bytes", {
				headers: {
					"Content-Type": "image/jpeg",
					"Content-Range": "bytes 0-10/100",
					"Set-Cookie": "secret=1",
					"X-Frame-Options": "DENY",
				},
			});

		const response = await unitFetch("/img-original/img/2026/example.jpg", {
			headers: {
				Range: "bytes=0-10",
				Cookie: "session=should-not-forward",
				Authorization: "Bearer should-not-forward",
			},
		});

		expect(response.status).toBe(206);
		expect(new TextDecoder().decode(await response.arrayBuffer())).toBe(
			"image-bytes",
		);
		expect(response.headers.get("cache-control")).toContain("immutable");
		expect(response.headers.get("cdn-cache-control")).toContain("max-age=");
		expect(response.headers.get("set-cookie")).toBeNull();
		expect(response.headers.get("x-frame-options")).toBeNull();
	});

	it("proxies 304 Not Modified responses for images without failing", async () => {
		fetchMock
			.get("https://i.pximg.net")
			.intercept({
				path: "/img-original/img/2026/cached.jpg",
				headers: (headers) => headers["if-none-match"] === '"etag-123"',
			})
			.reply(304, undefined, {
				headers: {
					ETag: '"etag-123"',
				},
			});

		const response = await unitFetch("/img-original/img/2026/cached.jpg", {
			headers: {
				"If-None-Match": '"etag-123"',
			},
		});

		expect(response.status).toBe(304);
		expect(response.headers.get("etag")).toBe('"etag-123"');
		expect(response.headers.get("access-control-allow-origin")).toBe("*");
	});

	it("allows ugoira zip archives in short and full domain modes", async () => {
		const zipPath =
			"/img-zip-ugoira/img/2026/01/01/00/00/00/123456_ugoira600x600.zip";

		fetchMock
			.get("https://i.pximg.net")
			.intercept({ path: zipPath })
			.reply(200, "zip-data", {
				headers: { "Content-Type": "application/zip" },
			})
			.times(2);

		const shortRes = await unitFetch(zipPath);
		expect(shortRes.status).toBe(200);
		expect(new TextDecoder().decode(await shortRes.arrayBuffer())).toBe(
			"zip-data",
		);

		const fullRes = await unitFetch(`/i.pximg.net${zipPath}`);
		expect(fullRes.status).toBe(200);
		expect(new TextDecoder().decode(await fullRes.arrayBuffer())).toBe(
			"zip-data",
		);
	});

	it("allows short-path profile background images", async () => {
		const bgPath = "/background/img/2026/01/01/00/00/00/123456_bg.jpg";
		fetchMock
			.get("https://i.pximg.net")
			.intercept({ path: bgPath })
			.reply(200, "bg-bytes", {
				headers: { "Content-Type": "image/jpeg" },
			});

		const response = await unitFetch(bgPath);
		expect(response.status).toBe(200);
		expect(new TextDecoder().decode(await response.arrayBuffer())).toBe(
			"bg-bytes",
		);
	});

	it("allows short-path novel-cover-master images on i.pximg.net", async () => {
		const coverPath =
			"/novel-cover-master/img/2026/01/01/00/00/00/123456_cover.jpg";
		fetchMock
			.get("https://i.pximg.net")
			.intercept({ path: coverPath })
			.reply(200, "cover-bytes", {
				headers: { "Content-Type": "image/jpeg" },
			});

		const response = await unitFetch(coverPath);
		expect(response.status).toBe(200);
		expect(new TextDecoder().decode(await response.arrayBuffer())).toBe(
			"cover-bytes",
		);
	});

	it("routes short-path /common static assets to s.pximg.net", async () => {
		const commonPath = "/common/images/no_profile.png";
		fetchMock
			.get("https://s.pximg.net")
			.intercept({ path: commonPath })
			.reply(200, "avatar-bytes", {
				headers: { "Content-Type": "image/png" },
			});

		const response = await unitFetch(commonPath);
		expect(response.status).toBe(200);
		expect(new TextDecoder().decode(await response.arrayBuffer())).toBe(
			"avatar-bytes",
		);
	});

	it("rejects non-image Content-Type on image hosts", async () => {
		fetchMock
			.get("https://i.pximg.net")
			.intercept({ path: "/img-original/img/2026/fake.jpg" })
			.reply(200, "<html>not an image</html>", {
				headers: { "Content-Type": "text/html" },
			});

		const response = await unitFetch("/img-original/img/2026/fake.jpg");

		expect(response.status).toBe(502);
		expect(await response.text()).toBe("Upstream returned a non-image response");
	});

	it("proxies API requests with auth headers and enforces CDN no-store", async () => {
		fetchMock
			.get("https://app-api.pixiv.net")
			.intercept({
				path: "/v1/illust/detail?illust_id=123",
				headers: (headers) =>
					headers.authorization === "Bearer token-abc" &&
					!("origin" in headers),
			})
			.reply(200, JSON.stringify({ illust: { id: 123 } }), {
				headers: {
					"Content-Type": "application/json",
					"Cache-Control": "public, max-age=60",
				},
			});

		const response = await unitFetch("/v1/illust/detail?illust_id=123", {
			headers: {
				Authorization: "Bearer token-abc",
				Origin: "https://web-client.example",
			},
		});

		expect(response.status).toBe(200);
		expect(response.headers.get("cdn-cache-control")).toBe("no-store");
		expect(await response.json()).toEqual({ illust: { id: 123 } });
	});

	it("preserves upstream error body for OAuth and API 4xx responses", async () => {
		const errorPayload = {
			has_error: true,
			errors: { system: { message: "invalid_grant" } },
		};

		fetchMock
			.get("https://oauth.secure.pixiv.net")
			.intercept({
				path: "/auth/token",
				method: "POST",
			})
			.reply(400, JSON.stringify(errorPayload), {
				headers: { "Content-Type": "application/json" },
			});

		const response = await unitFetch("/auth/token", {
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded" },
			body: "grant_type=refresh_token&refresh_token=expired",
		});

		expect(response.status).toBe(400);
		expect(response.headers.get("cdn-cache-control")).toBe("no-store");
		expect(response.headers.get("access-control-allow-methods")).toContain(
			"POST",
		);
		expect(await response.json()).toEqual(errorPayload);
	});

	it("supports Pixiv-Viewer /pixiv-app-api and /pixiv-oauth path aliases", async () => {
		const preflight = await unitFetch("/pixiv-oauth/auth/token", {
			method: "OPTIONS",
		});
		expect(preflight.status).toBe(204);
		expect(preflight.headers.get("access-control-allow-methods")).toContain(
			"POST",
		);

		fetchMock
			.get("https://app-api.pixiv.net")
			.intercept({ path: "/v1/illust/ranking?mode=day" })
			.reply(200, JSON.stringify({ illusts: [] }), {
				headers: { "Content-Type": "application/json" },
			});

		const apiRes = await unitFetch("/pixiv-app-api/v1/illust/ranking?mode=day");
		expect(apiRes.status).toBe(200);
		expect(apiRes.headers.get("cdn-cache-control")).toBe("no-store");
		expect(await apiRes.json()).toEqual({ illusts: [] });

		fetchMock
			.get("https://oauth.secure.pixiv.net")
			.intercept({ path: "/auth/token", method: "POST" })
			.reply(200, JSON.stringify({ access_token: "ok" }), {
				headers: { "Content-Type": "application/json" },
			});

		const oauthRes = await unitFetch("/pixiv-oauth/auth/token", {
			method: "POST",
			body: "grant_type=refresh_token",
		});
		expect(oauthRes.status).toBe(200);
		expect(await oauthRes.json()).toEqual({ access_token: "ok" });
	});

	it("follows allowed same-category image redirects and blocks cross-category redirects", async () => {
		fetchMock
			.get("https://i.pximg.net")
			.intercept({ path: "/img-original/img/2026/redirect.jpg" })
			.reply(302, "", {
				headers: {
					Location: "https://s.pximg.net/common/images/final.jpg",
				},
			});

		fetchMock
			.get("https://s.pximg.net")
			.intercept({ path: "/common/images/final.jpg" })
			.reply(200, "redirected-image", {
				headers: { "Content-Type": "image/jpeg" },
			});

		const okRes = await unitFetch("/img-original/img/2026/redirect.jpg");
		expect(okRes.status).toBe(200);
		expect(new TextDecoder().decode(await okRes.arrayBuffer())).toBe(
			"redirected-image",
		);

		fetchMock
			.get("https://i.pximg.net")
			.intercept({ path: "/img-original/img/2026/bad-redirect.jpg" })
			.reply(302, "", {
				headers: {
					Location: "https://app-api.pixiv.net/v1/user/detail",
				},
			});

		const blockedRes = await unitFetch(
			"/img-original/img/2026/bad-redirect.jpg",
		);
		expect(blockedRes.status).toBe(502);
	});

	it("strips sensitive headers on cross-host API redirects and switches POST 303 to GET", async () => {
		fetchMock
			.get("https://app-api.pixiv.net")
			.intercept({
				path: "/v1/redirect-test",
				method: "POST",
			})
			.reply(303, "", {
				headers: {
					Location: "https://www.pixiv.net/ajax/result",
				},
			});

		fetchMock
			.get("https://www.pixiv.net")
			.intercept({
				path: "/ajax/result",
				method: "GET",
				headers: (headers) =>
					!("authorization" in headers) && !("cookie" in headers),
			})
			.reply(200, JSON.stringify({ ok: true }), {
				headers: { "Content-Type": "application/json" },
			});

		const response = await unitFetch("/v1/redirect-test", {
			method: "POST",
			headers: {
				Authorization: "Bearer secret",
				Cookie: "PHPSESSID=secret",
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ a: 1 }),
		});

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ ok: true });
	});

	it("serves the root response through the deployed Worker", async () => {
		const response = await SELF.fetch("https://example.com/");

		expect(response.status).toBe(200);
		expect(await response.text()).toContain("Pixiv Proxy is running.");
	});
});
