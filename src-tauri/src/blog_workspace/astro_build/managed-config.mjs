import config from "./astro.config.mjs";

const supported = new Set(["output", "site", "base", "trailingSlash"]);
if (
	!config ||
	typeof config !== "object" ||
	Array.isArray(config) ||
	Object.keys(config).some((key) => !supported.has(key)) ||
	(config.output !== undefined && config.output !== "static")
) {
	throw new Error(
		"Studio supports static Astro configuration with only site, base, and trailingSlash.",
	);
}

export default {
	site: config.site,
	base: config.base,
	trailingSlash: config.trailingSlash,
	output: "static",
	outDir: "../public",
	cacheDir: "./.astro-cache",
	vite: {
		cacheDir: "./.vite-cache",
		resolve: { preserveSymlinks: true },
		optimizeDeps: { noDiscovery: true, include: [] },
		ssr: { optimizeDeps: { noDiscovery: true, include: [] } },
	},
};
