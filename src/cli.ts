import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import * as p from "@clack/prompts"
import Table from "cli-table3"
import { Command } from "commander"
import pc from "picocolors"
import {
	generateEnvFile,
	getApps,
	getEnvironments,
	getGroups,
	getGroupVars,
	loadEnvData,
	loadProfiles,
	resolveProfile,
} from "./env"

const parseOverrides = (argv: string[]) => {
	const reserved = new Set(["dry-run", "interactive", "help", "version", "profile", "list-profiles", "config"])
	const overrides: Record<string, string> = {}
	const cleanArgs: string[] = []

	const filteredArgs = argv.filter((a) => a !== "--")

	for (const arg of filteredArgs) {
		if (arg.startsWith("--") && arg.includes("=")) {
			const eq = arg.indexOf("=")
			const key = arg.slice(2, eq)
			if (!reserved.has(key)) {
				overrides[key] = arg.slice(eq + 1)
				continue
			}
		}
		cleanArgs.push(arg)
	}

	return { overrides, cleanArgs }
}

const buildGroupEnvs = (
	envData: ReturnType<typeof loadEnvData>,
	overrides: Record<string, string>,
	baseEnv?: string,
) => {
	const allGroupEnvs: Record<string, Record<string, string>> = {}

	for (const appName of getApps(envData)) {
		allGroupEnvs[appName] = {}
		for (const group of getGroups(envData, appName)) {
			const env = overrides[group] ?? baseEnv
			if (env) {
				allGroupEnvs[appName]![group] = env
			}
		}
	}

	return allGroupEnvs
}

const truncate = (str: string, max: number) => {
	if (str.length > max) {
		return `${str.slice(0, max - 1)}…`
	}
	return str
}

const buildComparisonTable = (envData: ReturnType<typeof loadEnvData>, appName: string, group: string) => {
	const envs = getEnvironments(envData, appName, group)
	const allVars = envs.map((e) => getGroupVars(envData, appName, group, e))
	const keys = Object.keys(allVars[0]!)

	const table = new Table({
		head: [pc.dim("variable"), ...envs.map((e) => pc.bold(pc.cyan(e)))],
		chars: {
			mid: "",
			"left-mid": "",
			"mid-mid": "",
			"right-mid": "",
			top: "─",
			"top-mid": "┬",
			"top-left": "┌",
			"top-right": "┐",
			bottom: "─",
			"bottom-mid": "┴",
			"bottom-left": "└",
			"bottom-right": "┘",
			left: "│",
			right: "│",
			middle: "│",
		},
		style: { head: [], border: ["dim"], compact: true },
		truncate: "…",
		colWidths: [42, ...envs.map(() => 32)],
	})

	const stripe = (s: string) => {
		return `\x1b[48;5;235m${s}\x1b[49m`
	}

	const identity = (s: string) => {
		return s
	}

	for (let i = 0; i < keys.length; i++) {
		const key = keys[i]!
		const wrap = i % 2 === 1 ? stripe : identity

		const row = [wrap(pc.white(truncate(key, 40).padEnd(40)))]
		for (const vars of allVars) {
			const v = vars![key] ?? ""
			let cell = pc.white(truncate(v, 30))
			if (v === "") {
				cell = pc.dim('""')
			}
			row.push(wrap(cell.padEnd(30)))
		}
		table.push(row)
	}

	return table.toString()
}

const promptInteractive = async (
	envData: ReturnType<typeof loadEnvData>,
	allGroupEnvs: Record<string, Record<string, string>>,
) => {
	p.intro(pc.bgCyan(pc.black(" env-generator ")))

	for (const appName of getApps(envData)) {
		const outputPath = envData[appName]!.outputPath as string
		const groups = getGroups(envData, appName)

		p.log.step(`${pc.bold(pc.cyan(appName))} ${pc.dim(`→ ${outputPath}`)}`)

		for (const group of groups) {
			const envs = getEnvironments(envData, appName, group)
			const defaultEnv = allGroupEnvs[appName]?.[group]

			const table = buildComparisonTable(envData, appName, group)
			p.note(table, `${appName} › ${group}`)

			const initialValue = envs.includes(defaultEnv!) ? defaultEnv : envs[0]
			const chosen = await p.select({
				message: `${pc.cyan(appName)} › ${pc.bold(group)}`,
				options: envs.map((e) => ({ value: e, label: e })),
				initialValue,
			})

			if (p.isCancel(chosen)) {
				p.cancel("Cancelled.")
				process.exit(0)
			}

			allGroupEnvs[appName]![group] = chosen
		}
	}
}

const writeEnvFiles = (
	envData: ReturnType<typeof loadEnvData>,
	allGroupEnvs: Record<string, Record<string, string>>,
	rootDir: string,
	dryRun: boolean,
) => {
	for (const appName of getApps(envData)) {
		const content = generateEnvFile(envData, appName, allGroupEnvs[appName]!)
		const outPath = envData[appName]!.outputPath as string
		const absPath = resolve(rootDir, outPath)

		if (dryRun) {
			p.note(content.trim(), `${appName} → ${outPath}`)
			continue
		}
		mkdirSync(dirname(absPath), { recursive: true })
		writeFileSync(absPath, content)
		p.log.success(`${pc.green(outPath)}`)
	}
}

const main = () => {
	const { overrides, cleanArgs } = parseOverrides(process.argv)

	const program = new Command()

	program
		.name("env-generator")
		.description("Generate .env files for all apps from env.json")
		.argument("[base-env]", "base environment for all groups (e.g. local, staging)")
		.option("-d, --dry-run", "preview without writing files")
		.option("-i, --interactive", "interactively select environment per group")
		.option("-p, --profile <name>", "use a saved profile from profiles.json")
		.option("-l, --list-profiles", "list available profiles")
		.option("-c, --config <dir>", "directory containing env.json and profiles.json", process.cwd())
		.action(
			async (
				baseEnv: string | undefined,
				opts: {
					dryRun?: boolean
					interactive?: boolean
					profile?: string
					listProfiles?: boolean
					config: string
				},
			) => {
				const configDir = resolve(opts.config)
				const envData = loadEnvData(configDir)
				const profiles = loadProfiles(configDir)

				if (opts.listProfiles) {
					console.log("\nAvailable profiles:\n")
					for (const [name, profile] of Object.entries(profiles)) {
						const desc = profile.description ?? ""
						console.log(`  ${pc.bold(pc.cyan(name.padEnd(25)))} ${pc.dim(desc)}`)
					}
					console.log(`\nUsage:\n`)
					console.log(`  ${pc.dim("$")} npx env-generator -- -p ${pc.cyan("<profile-name>")}`)
					console.log(`  ${pc.dim("$")} npx env-generator -- -p ${pc.cyan("<profile-name>")} --dry-run`)
					console.log("")
					return
				}

				if (!baseEnv && !opts.interactive && !opts.profile) {
					console.log("")
					program.help()
				}

				let allGroupEnvs: Record<string, Record<string, string>>

				if (opts.profile) {
					const profile = profiles[opts.profile]
					if (!profile) {
						console.error(`\nUnknown profile: ${opts.profile}`)
						console.error(`Run with --list-profiles to see available profiles.\n`)
						process.exit(1)
					}
					allGroupEnvs = resolveProfile(envData, profile)
					for (const appName of getApps(envData)) {
						for (const group of getGroups(envData, appName)) {
							if (overrides[group]) {
								allGroupEnvs[appName]![group] = overrides[group]!
							}
						}
					}
				}

				if (!opts.profile) {
					allGroupEnvs = buildGroupEnvs(envData, overrides, baseEnv)
				}

				if (opts.interactive) {
					await promptInteractive(envData, allGroupEnvs!)
				}

				if (!opts.interactive) {
					const overrideDesc = Object.entries(overrides)
						.map(([k, v]) => `${k}=${v}`)
						.join(", ")
					const label = opts.profile ?? baseEnv ?? "interactive"
					let title = ` env-generator — ${label} `
					if (overrideDesc) {
						title = ` env-generator — ${label} + ${overrideDesc} `
					}
					p.intro(pc.bgCyan(pc.black(title)))
				}

				writeEnvFiles(envData, allGroupEnvs!, process.cwd(), opts.dryRun ?? false)

				if (opts.dryRun) {
					p.outro(pc.yellow("Dry run — no files written"))
					return
				}
				p.outro(pc.green("Done!"))
			},
		)

	program.parse(cleanArgs)
}

main()
