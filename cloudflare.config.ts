import { existsSync } from "node:fs";
import { defineConfig } from "cf/config";

if (existsSync(".env")) {
	process.loadEnvFile(".env");
}

const customDomains = (process.env.PIXIV_PROXY_DOMAIN ?? "")
	.split(",")
	.map((domain) => domain.trim())
	.filter(Boolean);

export default defineConfig({
	worker: {
		name: "pixiv-proxy",
		compatibilityDate: "2026-03-10",
		entrypoint: "src/index.js",
		workersDev: customDomains.length === 0,
		observability: {
			enabled: true,
			logs: {
				enabled: true,
				headSamplingRate: 0.1,
			},
			traces: {
				enabled: true,
				headSamplingRate: 0.1,
			},
		},
		...(customDomains.length > 0 ? { domains: customDomains } : {}),
	},
});
