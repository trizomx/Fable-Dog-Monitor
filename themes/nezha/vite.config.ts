import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const revision = readFileSync(
	new URL("./.upstream-revision", import.meta.url),
	"utf8",
).trim();
// Run numbers are scoped to each workflow; only the theme's run number belongs here.
const buildNumber = process.env.GITHUB_WORKFLOW === "Build Nezha theme"
	? process.env.GITHUB_RUN_NUMBER ?? ""
	: "";
export default defineConfig({
	base: "./",
	publicDir: fileURLToPath(new URL("./public", import.meta.url)),
	plugins: [react()],
	define: {
		"import.meta.env.VITE_GIT_HASH": JSON.stringify(revision.slice(0, 7)),
		"import.meta.env.VITE_THEME_BUILD_NUMBER": JSON.stringify(/^[1-9]\d*$/.test(buildNumber) ? buildNumber : ""),
	},
	resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
	server: {
		// Serve only the theme and the shared brand artwork in development/tests.
		fs: {
			allow: [
				fileURLToPath(new URL(".", import.meta.url)),
				fileURLToPath(new URL("../../public/os-icons", import.meta.url)),
			],
		},
		proxy: process.env.MONITOR_URL
			? {
					"/api/ws": {
						target: process.env.MONITOR_URL,
						ws: true,
						changeOrigin: true,
					},
					"/api": { target: process.env.MONITOR_URL, changeOrigin: true },
					"/flags": { target: process.env.MONITOR_URL, changeOrigin: true },
				}
			: undefined,
	},
});
