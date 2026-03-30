import { defineConfig } from "tsup"

export default defineConfig([
	{
		entry: { env: "src/env.ts" },
		format: "esm",
		dts: true,
		clean: true,
	},
	{
		entry: { cli: "src/cli.ts" },
		format: "esm",
		banner: { js: "#!/usr/bin/env node" },
		clean: false,
	},
])
