import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import cluster from 'node:cluster'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/*
 * Dopame adapter for Misskey.
 *
 * The backend runs inside the runtime's network sandbox, so it cannot reach
 * services on the host's 127.0.0.1. Worse, a second app window may be a
 * second app instance with its own network namespace. The only thing all
 * instances share is the persistent app directory, so PostgreSQL and Valkey
 * listen on Unix sockets there and every instance reuses the same servers.
 */

const here = fileURLToPath(new URL('.', import.meta.url))
const appRoot = join(here, '..')

// acdev 1.2.3 points ACDE_APP_DATA at <data>/acde/apps/<id>, which lives in the
// app sandbox's tmpfs and is recreated on every launch. The persistent
// per-app directory is <data>/acde/storage/app-<id> (the runtime bind-mounts
// it; web storage such as localStorage lives there too).
const runtimeData = process.env.ACDE_APP_DATA ?? process.cwd()
const persistentData = join(runtimeData, '..', '..', 'storage', `app-${basename(runtimeData)}`)
const data = existsSync(persistentData) ? persistentData : runtimeData

// The development tree keeps the Linux build in upstream-linux; the final
// repository commits it under runtime/upstream so a fresh clone can build
// without pnpm or network access.
const upstreamRoot = existsSync(join(appRoot, 'runtime', 'upstream'))
	? join(appRoot, 'runtime', 'upstream')
	: join(appRoot, 'upstream-linux')
const backendDir = join(upstreamRoot, 'packages', 'backend')
const backendRequire = createRequire(join(backendDir, 'package.json'))
const entry = join(backendDir, 'built', 'entry.js')
const runtimeBin = join(appRoot, 'runtime', 'bin')
const runtimeLib = join(appRoot, 'runtime', 'lib')

if (!existsSync(entry)) {
	fail(`Misskey entry not found: ${entry}. Build upstream first (pnpm build).`)
}

const serviceRoot = join(data, 'services')
const pgData = join(serviceRoot, 'postgres')
const pgSocket = join(serviceRoot, 'pgsocket')
const valkeyData = join(serviceRoot, 'valkey')
const valkeySocket = join(serviceRoot, 'valkey.sock')
const filesDir = join(data, 'files')
const configDir = join(data, 'config')
const configFile = join(configDir, 'default.yml')

mkdirSync(serviceRoot, { recursive: true })
mkdirSync(pgSocket, { recursive: true })
mkdirSync(valkeyData, { recursive: true })
mkdirSync(filesDir, { recursive: true })
mkdirSync(configDir, { recursive: true })

function log(message: string): void {
	console.log(`[dopame-services] ${message}`)
}

function fail(message: string): never {
	console.error(`[dopame-services] ${message}`)
	process.exit(1)
}

// Prefer binaries shipped in the package (backend/runtime/bin), then PATH.
function bin(name: string): string {
	const bundled = join(appRoot, 'runtime', 'bin', name)
	return existsSync(bundled) ? bundled : name
}

// A service child must not inherit the runtime's preload/socket/port
// variables. Keep only what a normal program needs; LD_LIBRARY_PATH stays so a
// bundled PostgreSQL can point at its own libraries.
function serviceEnv(): NodeJS.ProcessEnv {
	const env = {
		...process.env,
		PATH: `${runtimeBin}:${process.env.PATH ?? ''}`,
		LD_LIBRARY_PATH: `${runtimeLib}${process.env.LD_LIBRARY_PATH ? `:${process.env.LD_LIBRARY_PATH}` : ''}`,
	}
	for (const key of [
		'ACDE_APP_DATA',
		'ACDE_APP_ID',
		'ACDE_APP_SOCKETS',
		'ACDE_APP_CHANNEL',
		'ACDE_LISTEN_SOCKET',
		'BUN_PRELOAD',
		'BUN_OPTIONS',
		'NODE_OPTIONS',
		'PORT',
	]) {
		delete env[key]
	}
	return env
}

function run(name: string, args: string[], cwd?: string): boolean {
	const result = spawnSync(bin(name), args, {
		cwd,
		encoding: 'utf8',
		env: serviceEnv(),
	})
	if (result.status !== 0) {
		log(`${name} ${args.join(' ')} failed (status ${result.status})`)
		if (result.stdout) log(result.stdout.trim())
		if (result.stderr) log(result.stderr.trim())
		return false
	}
	return true
}

const children: ChildProcess[] = []
let postgresStarted = false
let valkeyStarted = false
let watchdog: ReturnType<typeof setInterval> | null = null

function start(name: string, args: string[], cwd?: string): ChildProcess {
	log(`starting ${name} ${args.join(' ')}`)
	const child = spawn(bin(name), args, {
		cwd,
		env: serviceEnv(),
		stdio: ['ignore', 'pipe', 'pipe'],
	})
	child.stdout?.on('data', (chunk: Buffer) => process.stdout.write(`[${name}] ${chunk}`))
	child.stderr?.on('data', (chunk: Buffer) => process.stderr.write(`[${name}] ${chunk}`))
	child.on('exit', (code, signal) => log(`${name} exited code=${code} signal=${signal}`))
	children.push(child)
	return child
}

function stopServices(): void {
	// Do not run pg_ctl/valkey-cli shutdown here: the runtime ends the whole
	// process group/PID namespace anyway, and a 3-second pg_ctl wait makes a
	// page reload's backend restart miss the page's 10-second fetch window.
	// PostgreSQL is crash-safe; the next start recovers from WAL.
	postgresStarted = false
	valkeyStarted = false
	for (const child of children) {
		if (child.exitCode == null && !child.killed) {
			child.kill('SIGTERM')
		}
	}
}

function shutdown(code = 0): void {
	if (watchdog != null) {
		clearInterval(watchdog)
		watchdog = null
	}
	stopServices()
	process.exit(code)
}

process.on('exit', () => {
	for (const child of children) {
		if (child.exitCode == null && !child.killed) child.kill('SIGTERM')
	}
})
process.on('SIGTERM', () => shutdown(0))
process.on('SIGINT', () => shutdown(0))

log(`data=${data} appRoot=${appRoot} PATH=${process.env.PATH ?? ''}`)

const startLock = join(serviceRoot, 'start.lock')
let serviceStarting: Promise<void> | null = null

function pgReady(): boolean {
	const result = spawnSync(bin('pg_isready'), ['-h', pgSocket, '-p', '5432', '-U', 'misskey', '-d', 'postgres'], {
		env: serviceEnv(),
		encoding: 'utf8',
	})
	return result.status === 0
}

function valkeyReady(): boolean {
	if (!existsSync(valkeySocket)) return false
	const result = spawnSync(bin('valkey-cli'), ['-s', valkeySocket, 'ping'], {
		env: serviceEnv(),
		encoding: 'utf8',
	})
	return result.status === 0 && (result.stdout ?? '').includes('PONG')
}

function isProcessAlive(pid: number): boolean {
	try {
		process.kill(pid, 0)
		return true
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === 'EPERM'
	}
}

// A lock left by a previous build can name a PID that the system has reused.
// Only a Misskey backend (this adapter or its cluster worker) may hold it.
function isOurBackend(pid: number): boolean {
	if (!isProcessAlive(pid)) return false
	try {
		const cmdline = readFileSync(`/proc/${pid}/cmdline`, 'utf8')
		return cmdline.includes('server.js') || cmdline.includes('entry.js')
	} catch {
		return true
	}
}

function readPostmasterPid(): number | null {
	try {
		const pid = Number(readFileSync(join(pgData, 'postmaster.pid'), 'utf8').split('\n')[0].trim())
		return Number.isInteger(pid) && pid > 0 ? pid : null
	} catch {
		return null
	}
}

function isPostgresProcess(pid: number): boolean {
	if (!isProcessAlive(pid)) return false
	try {
		return readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes('postgres')
	} catch {
		return true
	}
}

async function acquireStartLock(): Promise<() => void> {
	const deadline = Date.now() + 30_000
	while (true) {
		try {
			writeFileSync(startLock, String(process.pid), { flag: 'wx' })
			const heartbeat = setInterval(() => {
				try {
					writeFileSync(startLock, String(process.pid))
				} catch {
					// another process may have removed a stale lock; acquire will retry
				}
			}, 500)
			return () => {
				clearInterval(heartbeat)
				rmSync(startLock, { force: true })
			}
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
			let stale = false
			try {
				const age = Date.now() - statSync(startLock).mtimeMs
				if (age > 10_000) {
					log(`removing stale start lock (no heartbeat for ${Math.round(age / 1000)}s)`)
					stale = true
				} else {
					const owner = Number(readFileSync(startLock, 'utf8').trim())
					if (!Number.isInteger(owner) || owner <= 0 || !isOurBackend(owner)) stale = true
				}
			} catch {
				stale = true
			}
			if (stale) {
				rmSync(startLock, { force: true })
				continue
			}
			if (Date.now() > deadline) throw new Error(`timed out waiting for ${startLock}`)
			await new Promise(resolve => setTimeout(resolve, 100))
		}
	}
}

async function ensureServices(strict: boolean): Promise<void> {
	if (serviceStarting == null) {
		serviceStarting = (async () => {
			const release = await acquireStartLock()
			try {
				// --- PostgreSQL -------------------------------------------------
				if (!pgReady()) {
					log('no PostgreSQL on the shared socket; starting one')
					const postmasterPid = join(pgData, 'postmaster.pid')
					if (existsSync(postmasterPid)) {
						const pid = readPostmasterPid()
						if (pid != null && isPostgresProcess(pid)) {
							log(`waiting for the previous PostgreSQL (pid ${pid}) to exit`)
							for (let i = 0; i < 50 && isPostgresProcess(pid); i++) {
								await new Promise(resolve => setTimeout(resolve, 100))
							}
							if (isPostgresProcess(pid)) {
								log('stopping the previous PostgreSQL')
								spawnSync(bin('pg_ctl'), ['stop', '-D', pgData, '-m', 'immediate', '-w', '-t', '3'], {
									env: serviceEnv(),
									encoding: 'utf8',
								})
							}
						}
						if (pid != null && isPostgresProcess(pid)) {
							throw new Error(`previous PostgreSQL (pid ${pid}) is still running`)
						}
						log('removing stale postmaster.pid')
						rmSync(postmasterPid, { force: true })
					}

					if (!existsSync(join(pgData, 'PG_VERSION'))) {
						log('initializing PostgreSQL data directory')
						rmSync(pgData, { recursive: true, force: true })
						mkdirSync(pgData, { recursive: true })
						const ok = run('initdb', [
							'-D', pgData,
							'-U', 'misskey',
							'--auth=trust',
							'--encoding=UTF8',
							'--locale=C',
							'--no-sync',
						])
						if (!ok) throw new Error('initdb failed')
					}

					start('postgres', [
						'-D', pgData,
						'-p', '5432',
						'-k', pgSocket,
						'-c', 'listen_addresses=',
						'-c', 'shared_buffers=64MB',
						// mmap avoids stale SysV shared-memory segments when a
						// previous PostgreSQL was killed with its window: the new
						// server must not fail with "pre-existing shared memory
						// block ... is still in use" on the first restart try.
						'-c', 'shared_memory_type=mmap',
					])
					postgresStarted = true

					for (let i = 0; i < 120 && !pgReady(); i++) {
						await new Promise(resolve => setTimeout(resolve, 250))
					}
					if (!pgReady()) throw new Error('PostgreSQL did not become ready on the shared socket')
				} else {
					log('reusing the PostgreSQL already on the shared socket')
				}

				const databaseCheck = spawnSync(bin('psql'), [
					'-h', pgSocket,
					'-p', '5432',
					'-U', 'misskey',
					'-d', 'postgres',
					'-tAc', "SELECT 1 FROM pg_database WHERE datname='misskey_dopame'",
				], { encoding: 'utf8', env: serviceEnv() })

				if (databaseCheck.status !== 0) {
					throw new Error(`psql check failed: ${databaseCheck.stderr || databaseCheck.stdout}`)
				}
				if ((databaseCheck.stdout ?? '').trim() !== '1') {
					log('creating misskey_dopame database')
					if (!run('createdb', ['-h', pgSocket, '-p', '5432', '-U', 'misskey', 'misskey_dopame'])) {
						throw new Error('createdb failed')
					}
				}

				// --- Valkey -----------------------------------------------------
				if (!valkeyReady()) {
					log('no Valkey on the shared socket; starting one')
					rmSync(valkeySocket, { force: true })
					start('valkey-server', [
						'--port', '0',
						'--unixsocket', valkeySocket,
						'--unixsocketperm', '700',
						'--dir', valkeyData,
						// Persist: notification streams and BullMQ queues live in
						// Valkey; without AOF every app restart loses them.
						'--appendonly', 'yes',
						'--appendfsync', 'everysec',
						'--save', '300', '1',
					])
					valkeyStarted = true

					for (let i = 0; i < 120 && !valkeyReady(); i++) {
						await new Promise(resolve => setTimeout(resolve, 250))
					}
					if (!valkeyReady()) throw new Error('Valkey did not become ready on the shared socket')
				} else {
					log('reusing the Valkey already on the shared socket')
				}

				log('PostgreSQL and Valkey are ready')
			} finally {
				release()
			}
		})().finally(() => {
			serviceStarting = null
		})
	}

	const current = serviceStarting as Promise<void>
	if (strict) return current
	return current.catch(error => {
		log(`service start failed: ${error instanceof Error ? error.message : String(error)}`)
	})
}

function startWatchdog(): void {
	if (cluster.isWorker || watchdog != null) return
	watchdog = setInterval(() => {
		if (serviceStarting != null) return
		if (pgReady() && valkeyReady()) return
		log('shared PostgreSQL/Valkey are down; restarting')
		void ensureServices(false)
	}, 1000)
}

// Only the cluster primary owns PostgreSQL/Valkey, the generated config and
// the migrations. A cluster worker must not repeat them. If setupPrimary() is
// unavailable, the worker runs this adapter again and skips this block, then
// imports Misskey's entry below.
if (!cluster.isWorker) {
	try {
		await ensureServices(true)
	} catch (error) {
		fail(`service startup failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
	}

	// --- Misskey config ---------------------------------------------------
	// Point Misskey at the shared sockets and at the writable upload directory.
	// js-yaml is part of the backend's production dependencies.
	const yaml = backendRequire('js-yaml') as {
		load: (text: string) => Record<string, any>
		dump: (value: unknown, options?: Record<string, unknown>) => string
	}
	const template = yaml.load(readFileSync(join(appRoot, 'config', 'default.yml'), 'utf8'))
	template.db = { ...(template.db ?? {}), host: pgSocket, port: 5432 }
	template.redis = { path: valkeySocket }
	template.clusterLimit = 1
	writeFileSync(configFile, yaml.dump(template, { lineWidth: 1000, noRefs: true }))
}

process.env.NODE_ENV = 'production'
process.env.MISSKEY_CONFIG_YML = configFile
process.env.MISSKEY_FILES_DIR = filesDir

if (!cluster.isWorker) {
	// --- Misskey schema ---------------------------------------------------
	backendRequire('reflect-metadata')

	log('running Misskey migrations')
	const migrationCwd = process.cwd()
	try {
		process.chdir(backendDir)
		const { default: dataSource } = await import(join(backendDir, 'ormconfig.js'))
		await dataSource.initialize()
		const applied = await dataSource.runMigrations()
		log(`migrations applied: ${applied.length}`)
		await dataSource.destroy()
	} catch (error) {
		fail(`migration failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
	} finally {
		process.chdir(migrationCwd)
	}

	startWatchdog()
}

// Misskey resolves file paths relative to the working directory in a few
// places; keep them in the writable app data directory.
process.chdir(data)

// Run Misskey's own entry in cluster workers instead of re-running this
// adapter. entry.ts then takes its cluster.isWorker branch (workerMain).
if (cluster.isPrimary && typeof cluster.setupPrimary === 'function') {
	cluster.setupPrimary({ exec: entry })
}

await import(entry)
