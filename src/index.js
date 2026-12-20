const DEFAULT_HOST = "i.pximg.net";
const REFERER = "https://www.pixiv.net/";
const CACHE_TTL = 60 * 60 * 24 * 30;
const MAX_REDIRECTS = 3;

const DEFAULT_IMAGE_USER_AGENT =
	"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

const ALLOWED_IMAGE_METHODS = new Set(["GET", "HEAD"]);

const ALLOWED_API_METHODS = new Set([
	"GET",
	"HEAD",
	"POST",
	"PUT",
	"DELETE",
	"PATCH",
]);

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const IMAGE_HOSTS = new Set([
	"i.pximg.net",
	"s.pximg.net",
	"imp.pixiv.net",
	"source.pixiv.net",
]);

const API_HOSTS = new Set([
	"app-api.pixiv.net",
	"oauth.secure.pixiv.net",
	"accounts.pixiv.net",
	"www.pixiv.net",
	"touch.pixiv.net",
]);

const SHORT_PATH_IMAGE_PREFIXES = new Set([
	"img-original",
	"img-master",
	"c",
	"custom-thumb",
	"novel-img",
	"img-zip-ugoira",
	"user-profile",
	"novel-cover",
	"novel-cover-master",
	"background",
]);

const SHORT_PATH_STATIC_IMAGE_PREFIXES = new Set(["common"]);

const API_HOST_ALIASES = new Map([
	["pixiv-app-api", "app-api.pixiv.net"],
	["pixiv-oauth", "oauth.secure.pixiv.net"],
]);

const SHORT_PATH_API_PREFIXES = new Set(["v1", "v2", "v3", "web", "api"]);

const SHORT_PATH_OAUTH_PREFIXES = new Set(["auth"]);

const ALLOWED_IMAGE_EXTENSIONS = [
	".jpg",
	".jpeg",
	".png",
	".gif",
	".webp",
	".avif",
	".bmp",
	".zip", // Pixiv Ugoira (动图压缩包)
];

const ALLOWED_IMAGE_REQUEST_HEADERS = new Set([
	"accept",
	"accept-encoding",
	"if-modified-since",
	"if-none-match",
	"if-range",
	"range",
	"user-agent",
]);

const HOP_BY_HOP_HEADERS = new Set([
	"cf-connecting-ip",
	"cf-ipcountry",
	"cf-ray",
	"cf-visitor",
	"cf-worker",
	"x-forwarded-for",
	"x-forwarded-proto",
	"x-real-ip",
	"connection",
	"keep-alive",
	"origin",
	"proxy-authenticate",
	"proxy-authorization",
	"te",
	"trailer",
	"transfer-encoding",
	"upgrade",
	"host",
]);

const CROSS_HOST_STRIPPED_HEADERS = [
	"authorization",
	"cookie",
	"proxy-authorization",
];

export default {
	async fetch(request) {
		return handleRequest(request);
	},
};

async function handleRequest(request) {
	const requestUrl = new URL(request.url);
	const firstSegment = getFirstPathSegment(requestUrl.pathname);
	const isApi = isApiFirstSegment(firstSegment);

	if (request.method === "OPTIONS") {
		return new Response(null, { status: 204, headers: corsHeaders(isApi) });
	}

	if (requestUrl.pathname === "/" || requestUrl.pathname === "") {
		return infoResponse();
	}

	const target = resolveTarget(requestUrl, request.method, isApi);
	if (target instanceof Response) {
		return target;
	}

	const targetUrl = new URL(`https://${target.host}/${target.path}`);
	targetUrl.search = requestUrl.search;

	try {
		const upstreamResponse = await fetchUpstream(
			targetUrl,
			request,
			target.isImageHost,
		);

		if (target.isImageHost) {
			if (
				!upstreamResponse.ok &&
				upstreamResponse.status !== 206 &&
				upstreamResponse.status !== 304
			) {
				await cancelBody(upstreamResponse);
				return upstreamErrorResponse(upstreamResponse.status, false);
			}

			if (
				upstreamResponse.status !== 304 &&
				!isAllowedMediaResponse(upstreamResponse)
			) {
				await cancelBody(upstreamResponse);
				return errorResponse(
					"Upstream returned a non-image response",
					502,
					false,
				);
			}
		}

		const isBodylessStatus =
			upstreamResponse.status === 204 || upstreamResponse.status === 304;
		if (isBodylessStatus) {
			await cancelBody(upstreamResponse);
		}

		const responseHeaders = new Headers(upstreamResponse.headers);
		for (const [name, value] of Object.entries(
			corsHeaders(!target.isImageHost),
		)) {
			responseHeaders.set(name, value);
		}

		if (target.isImageHost) {
			responseHeaders.set(
				"Cache-Control",
				`public, max-age=${CACHE_TTL}, immutable`,
			);
			responseHeaders.set("CDN-Cache-Control", `public, max-age=${CACHE_TTL}`);
		} else {
			// API and OAuth responses must never be cached by public CDN
			responseHeaders.set("CDN-Cache-Control", "no-store");
			if (!responseHeaders.has("Cache-Control")) {
				responseHeaders.set(
					"Cache-Control",
					"private, no-cache, no-store, must-revalidate",
				);
			}
		}

		responseHeaders.set("Cross-Origin-Resource-Policy", "cross-origin");
		responseHeaders.set("X-Content-Type-Options", "nosniff");
		responseHeaders.delete("content-security-policy");
		responseHeaders.delete("x-frame-options");
		responseHeaders.delete("set-cookie");

		return new Response(isBodylessStatus ? null : upstreamResponse.body, {
			status: upstreamResponse.status,
			statusText: upstreamResponse.statusText,
			headers: responseHeaders,
		});
	} catch (error) {
		console.error(
			JSON.stringify({
				event: "pixiv_proxy_fetch_failed",
				host: target.host,
				method: request.method,
				message: error instanceof Error ? error.message : "Unknown error",
			}),
		);
		return errorResponse("Proxy fetch failed", 502, !target.isImageHost);
	}
}

function resolveTarget(requestUrl, method, isApi) {
	if (!isSafePathname(requestUrl.pathname)) {
		return errorResponse("Invalid path", 400, isApi);
	}

	const pathParts = requestUrl.pathname.split("/").filter(Boolean);
	if (pathParts.length === 0) {
		return errorResponse("Missing target path", 400, isApi);
	}

	const firstPart = pathParts[0].toLowerCase();
	let host;
	let path;
	let isImageHost = false;

	if (IMAGE_HOSTS.has(firstPart)) {
		host = firstPart;
		path = pathParts.slice(1).join("/");
		isImageHost = true;
	} else if (API_HOSTS.has(firstPart)) {
		host = firstPart;
		path = pathParts.slice(1).join("/");
		isImageHost = false;
	} else if (API_HOST_ALIASES.has(firstPart)) {
		host = API_HOST_ALIASES.get(firstPart);
		path = pathParts.slice(1).join("/");
		isImageHost = false;
	} else if (SHORT_PATH_IMAGE_PREFIXES.has(firstPart)) {
		host = DEFAULT_HOST;
		path = pathParts.join("/");
		isImageHost = true;
	} else if (SHORT_PATH_STATIC_IMAGE_PREFIXES.has(firstPart)) {
		host = "s.pximg.net";
		path = pathParts.join("/");
		isImageHost = true;
	} else if (SHORT_PATH_API_PREFIXES.has(firstPart)) {
		host = "app-api.pixiv.net";
		path = pathParts.join("/");
		isImageHost = false;
	} else if (SHORT_PATH_OAUTH_PREFIXES.has(firstPart)) {
		host = "oauth.secure.pixiv.net";
		path = pathParts.join("/");
		isImageHost = false;
	} else if (firstPart.includes(".")) {
		return errorResponse("Blocked host", 403, false);
	} else {
		return errorResponse("Unsupported Pixiv path", 403, false);
	}

	if (!path) {
		return errorResponse(
			isImageHost ? "Missing image path" : "Missing API path",
			400,
			!isImageHost,
		);
	}

	// Method validation based on target category
	if (isImageHost) {
		if (!ALLOWED_IMAGE_METHODS.has(method)) {
			return methodNotAllowedResponse("GET, HEAD, OPTIONS", false);
		}
		if (!hasAllowedImageExtension(path)) {
			return errorResponse("Unsupported file type", 403, false);
		}
	} else {
		if (!ALLOWED_API_METHODS.has(method)) {
			return methodNotAllowedResponse(
				"GET, HEAD, POST, PUT, DELETE, PATCH, OPTIONS",
				true,
			);
		}
	}

	return { host, path, isImageHost };
}

function buildUpstreamHeaders(request, isImageHost) {
	const headers = new Headers();

	if (isImageHost) {
		for (const [key, value] of request.headers.entries()) {
			const lowerKey = key.toLowerCase();
			if (ALLOWED_IMAGE_REQUEST_HEADERS.has(lowerKey)) {
				headers.set(key, value);
			}
		}

		headers.set("Referer", REFERER);
		if (!headers.get("user-agent")) {
			headers.set("User-Agent", DEFAULT_IMAGE_USER_AGENT);
		}
		if (!headers.has("Accept")) {
			headers.set(
				"Accept",
				"image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
			);
		}
	} else {
		for (const [key, value] of request.headers.entries()) {
			const lowerKey = key.toLowerCase();
			if (!HOP_BY_HOP_HEADERS.has(lowerKey)) {
				headers.set(key, value);
			}
		}
	}

	return headers;
}

async function fetchUpstream(initialUrl, request, isImageHost) {
	let targetUrl = initialUrl;
	let currentMethod = request.method;
	let currentBody =
		currentMethod !== "GET" && currentMethod !== "HEAD" ? request.body : null;
	const upstreamHeaders = buildUpstreamHeaders(request, isImageHost);

	for (
		let redirectCount = 0;
		redirectCount <= MAX_REDIRECTS;
		redirectCount += 1
	) {
		const fetchInit = {
			method: currentMethod,
			headers: upstreamHeaders,
			body: currentBody,
			redirect: "manual",
		};

		if (isImageHost) {
			fetchInit.cf = {
				cacheEverything: true,
				cacheTtlByStatus: {
					"200-299": CACHE_TTL,
					"300-399": -1,
					"400-499": -1,
					"500-599": -1,
				},
			};
		}

		const response = await fetch(targetUrl, fetchInit);

		if (!REDIRECT_STATUSES.has(response.status)) {
			return response;
		}

		const location = response.headers.get("Location");
		await cancelBody(response);
		if (!location) {
			throw new Error("Upstream redirect is missing a Location header");
		}

		if (redirectCount === MAX_REDIRECTS) {
			throw new Error("Upstream exceeded the redirect limit");
		}

		const nextUrl = new URL(location, targetUrl);
		if (!isAllowedRedirect(nextUrl, isImageHost)) {
			throw new Error("Upstream redirect target is not allowed");
		}

		if (nextUrl.hostname.toLowerCase() !== targetUrl.hostname.toLowerCase()) {
			for (const headerName of CROSS_HOST_STRIPPED_HEADERS) {
				upstreamHeaders.delete(headerName);
			}
		}

		if (
			response.status === 303 ||
			((response.status === 301 || response.status === 302) &&
				currentMethod === "POST")
		) {
			currentMethod = "GET";
			currentBody = null;
			upstreamHeaders.delete("content-length");
			upstreamHeaders.delete("content-type");
		} else if (currentBody !== null) {
			throw new Error("Cannot replay request body on redirect");
		}

		targetUrl = nextUrl;
	}

	throw new Error("Upstream exceeded the redirect limit");
}

function isAllowedRedirect(url, isImageHost) {
	const host = url.hostname.toLowerCase();
	if (
		url.protocol !== "https:" ||
		url.username ||
		url.password ||
		!isSafePathname(url.pathname)
	) {
		return false;
	}

	if (isImageHost) {
		return IMAGE_HOSTS.has(host) && hasAllowedImageExtension(url.pathname);
	}

	return API_HOSTS.has(host);
}

function isSafePathname(pathname) {
	if (!pathname.startsWith("/") || pathname.includes("//")) {
		return false;
	}

	const decodedPathname = decodePathname(pathname);
	if (!decodedPathname || /%(?:2f|5c)/i.test(decodedPathname)) {
		return false;
	}

	return (
		!decodedPathname.includes("\\") &&
		!decodedPathname.includes("//") &&
		!decodedPathname.split("/").some((part) => part === "." || part === "..")
	);
}

function hasAllowedImageExtension(pathname) {
	const decodedPathname = decodePathname(pathname);
	if (!decodedPathname) {
		return false;
	}

	const lowerPathname = decodedPathname.toLowerCase();
	return ALLOWED_IMAGE_EXTENSIONS.some((extension) =>
		lowerPathname.endsWith(extension),
	);
}

function decodePathname(pathname) {
	let decodedPathname = pathname;

	try {
		for (let index = 0; index < 3; index += 1) {
			const nextPathname = decodeURIComponent(decodedPathname);
			if (nextPathname === decodedPathname) {
				break;
			}
			decodedPathname = nextPathname;
		}
	} catch {
		return null;
	}

	return decodedPathname;
}

function isAllowedMediaResponse(response) {
	const contentType = (response.headers.get("Content-Type") ?? "").toLowerCase();
	return (
		/^image\/(?:avif|bmp|gif|jpeg|png|webp)(?:;|$)/.test(contentType) ||
		/^(?:application\/zip|application\/octet-stream|application\/x-zip-compressed)(?:;|$)/.test(
			contentType,
		)
	);
}

async function cancelBody(response) {
	if (!response.body) {
		return;
	}

	try {
		await response.body.cancel();
	} catch {
		// Response is discarded
	}
}

function corsHeaders(isApi = false) {
	return {
		"Access-Control-Allow-Origin": "*",
		"Access-Control-Allow-Methods": isApi
			? "GET, HEAD, POST, PUT, DELETE, PATCH, OPTIONS"
			: "GET, HEAD, OPTIONS",
		"Access-Control-Allow-Headers": "*",
		"Access-Control-Expose-Headers":
			"Content-Length, Content-Range, Content-Type, ETag, Cache-Control",
		"Access-Control-Max-Age": "86400",
	};
}

function getFirstPathSegment(pathname) {
	return pathname.split("/").filter(Boolean)[0]?.toLowerCase();
}

function isApiFirstSegment(firstSegment) {
	if (!firstSegment) {
		return false;
	}

	return (
		API_HOSTS.has(firstSegment) ||
		API_HOST_ALIASES.has(firstSegment) ||
		SHORT_PATH_API_PREFIXES.has(firstSegment) ||
		SHORT_PATH_OAUTH_PREFIXES.has(firstSegment)
	);
}

function infoResponse() {
	return new Response(
		"Pixiv Proxy is running.\n\n" +
			"Supported domains:\n" +
			"  - Images: i.pximg.net, s.pximg.net, imp.pixiv.net, source.pixiv.net (supports .jpg, .jpeg, .png, .gif, .webp, .avif, .bmp, .zip)\n" +
			"  - App API: app-api.pixiv.net (v1, v2, v3, web, api)\n" +
			"  - OAuth & Web: oauth.secure.pixiv.net, accounts.pixiv.net, www.pixiv.net, touch.pixiv.net\n\n" +
			"Usage examples:\n" +
			"  - Full Image:  https://your-domain.com/i.pximg.net/img-original/...\n" +
			"  - Short Image: https://your-domain.com/img-original/img/2026/...\n" +
			"  - Ugoira Zip:  https://your-domain.com/img-zip-ugoira/...\n" +
			"  - Full API:    https://your-domain.com/app-api.pixiv.net/v1/illust/detail?illust_id=...\n" +
			"  - Short API:   https://your-domain.com/v1/illust/detail?illust_id=...\n" +
			"  - OAuth Token: https://your-domain.com/auth/token\n",
		{
			headers: {
				"Content-Type": "text/plain; charset=utf-8",
				"Cache-Control": "no-store",
				...corsHeaders(),
			},
		},
	);
}

function methodNotAllowedResponse(allowed = "GET, HEAD, OPTIONS", isApi = false) {
	return new Response("Method not allowed", {
		status: 405,
		headers: {
			Allow: allowed,
			"Cache-Control": "no-store",
			...corsHeaders(isApi),
		},
	});
}

function upstreamErrorResponse(status, isApi = false) {
	const responseStatus = status >= 400 && status <= 599 ? status : 502;
	return errorResponse(`Upstream error: ${status}`, responseStatus, isApi);
}

function errorResponse(message, status = 400, isApi = false) {
	return new Response(message, {
		status,
		headers: {
			"Content-Type": "text/plain; charset=utf-8",
			"Cache-Control": "no-store",
			...corsHeaders(isApi),
		},
	});
}
