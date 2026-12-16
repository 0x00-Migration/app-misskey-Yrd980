import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import cluster from 'node:cluster'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer, request as httpRequest, type ServerResponse } from 'node:http'
import { createRequire } from 'node:module'
import { connect as netConnect } from 'node:net'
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

// --- Early front door ------------------------------------------------------
// The gate page polls /__dopame_ready as soon as the window opens. If the
// public port were only opened by Misskey itself, every early fetch would fail
// (or wait for the runtime's 10 s timeout) while PostgreSQL/Valkey and
// Misskey start. Instead the adapter binds the public port immediately and
// answers the readiness probe; once the real server listens on an internal
// port (3100), HTTP and WebSocket traffic is forwarded to it in-process.
const publicPort = 3000
const upstreamPort = 3100
const appSocketsDir = process.env.ACDE_APP_SOCKETS
const upstreamSocketPath = appSocketsDir ? join(appSocketsDir, `${upstreamPort}.sock`) : null
let frontDoorReady = false
let frontDoorServer: ReturnType<typeof createServer> | null = null

function upstreamTarget(): { socketPath?: string; host?: string; port?: number } {
	if (upstreamSocketPath) return { socketPath: upstreamSocketPath }
	return { host: '127.0.0.1', port: upstreamPort }
}

function startFrontDoor(): void {
	if (frontDoorServer) return
	const server = createServer((req, res: ServerResponse) => {
		const url = req.url ?? '/'
		if (url === '/__dopame_ready' || url.startsWith('/__dopame_ready?')) {
			const body = JSON.stringify({ ready: frontDoorReady })
			res.writeHead(200, {
				'content-type': 'application/json; charset=utf-8',
				'cache-control': 'no-store',
				'content-length': String(Buffer.byteLength(body)),
			})
			res.end(body)
			return
		}
		if (!frontDoorReady) {
			const accept = String(req.headers.accept ?? '')
			if (req.method === 'GET' && accept.includes('text/html')) {
				// A page reload or navigation while the backend is restarting:
				// send the document back to the static gate page instead of an
				// error body. It waits for /__dopame_ready and opens the app.
				res.writeHead(302, {
					location: '/app/misskey/loading.html',
					'cache-control': 'no-store',
				})
				res.end()
				return
			}
			res.writeHead(503, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
			res.end('{"error":"starting"}')
			return
		}
		const headers = { ...req.headers }
		delete headers.connection
		delete headers['keep-alive']
		delete headers['proxy-connection']
		const upstreamReq = httpRequest(
			{ ...upstreamTarget(), method: req.method, path: url, headers },
			(upstreamRes) => {
				res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.statusMessage, upstreamRes.headers)
				upstreamRes.pipe(res)
			},
		)
		upstreamReq.on('error', (error) => {
			if (!res.headersSent) {
				res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' })
				res.end(JSON.stringify({ error: 'bad_gateway', message: error.message }))
			} else {
				res.destroy()
			}
		})
		res.on('close', () => {
			if (!res.writableFinished) upstreamReq.destroy()
		})
		req.on('error', () => upstreamReq.destroy())
		req.pipe(upstreamReq)
	})

	server.on('upgrade', (req, socket, head) => {
		if (!frontDoorReady) {
			socket.destroy()
			return
		}
		const upstream = upstreamSocketPath
			? netConnect({ path: upstreamSocketPath })
			: netConnect({ host: '127.0.0.1', port: upstreamPort })
		const onError = () => {
			socket.destroy()
			upstream.destroy()
		}
		upstream.on('error', onError)
		socket.on('error', onError)
		upstream.on('connect', () => {
			const lines = [`${req.method ?? 'GET'} ${req.url ?? '/'} HTTP/${req.httpVersion}`]
			for (let i = 0; i < req.rawHeaders.length; i += 2) {
				lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`)
			}
			upstream.write(lines.join('\r\n') + '\r\n\r\n')
			if (head && head.length > 0) upstream.write(head)
			upstream.pipe(socket)
			socket.pipe(upstream)
		})
	})

	server.on('error', (error) => {
		log(`front door error: ${error instanceof Error ? error.message : String(error)}`)
	})
	server.listen(publicPort, () => log(`front door listening on ${publicPort}`))
	frontDoorServer = server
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
				// --- PostgreSQL + Valkey ------------------------------------
				// Cold-start timings measured in the VM: PostgreSQL accepts
				// connections ~0.45s after spawn and Valkey ~0.15s, so the
				// old sequential startup (start one, poll at 250ms, then the
				// other) wasted ~0.7s of pure waiting. Spawn both first,
				// then poll at 50ms.
				let valkeySpawnedEarly = false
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
						// First start on an empty data directory: unpack the
						// pre-migrated PostgreSQL template shipped in the
						// package (runtime/template-postgres.tar.gz, built by
						// running this adapter once on an empty data dir)
						// instead of initdb + all migrations (measured
						// 1.9s + 5.4s of the first-run wait). The tarball
						// carries postgres/ and migrations-stamp.json; a
						// plain directory copy cannot be used because git
						// drops empty directories (pg_notify etc).
						// Any failure falls through to initdb below.
						const templateTar = join(appRoot, 'runtime', 'template-postgres.tar.gz')
						let extracted = false
						if (existsSync(templateTar)) {
							log('unpacking pre-migrated PostgreSQL template (first start)')
							rmSync(pgData, { recursive: true, force: true })
							mkdirSync(pgData, { recursive: true })
							const tarResult = spawnSync('tar', ['-xzf', templateTar, '-C', serviceRoot], {
								env: serviceEnv(),
								encoding: 'utf8',
							})
							extracted = tarResult.status === 0 && existsSync(join(pgData, 'PG_VERSION'))
							if (!extracted) {
								log(`template unpack failed (status ${tarResult.status}); falling back to initdb`)
							}
						}
						if (!extracted) {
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
					}

					// A previous instance killed with its window can leave a
					// stale socket lock naming a PID that a new sandbox reused
					// (e.g. our own valkey child): PostgreSQL then refuses to
					// start with "Is another postmaster using socket file".
					// No live postmaster owns the directory at this point.
					rmSync(join(pgSocket, '.s.PGSQL.5432'), { force: true })
					rmSync(join(pgSocket, '.s.PGSQL.5432.lock'), { force: true })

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

					// Start Valkey in parallel with PostgreSQL coming up
					// instead of waiting for the database check below.
					valkeySpawnedEarly = !valkeyReady()
					if (valkeySpawnedEarly) {
						log('no Valkey on the shared socket; starting one')
						rmSync(valkeySocket, { force: true })
						start('valkey-server', [
							'--port', '0',
							'--unixsocket', valkeySocket,
							'--unixsocketperm', '700',
							'--dir', valkeyData,
							'--appendonly', 'yes',
							'--appendfsync', 'everysec',
							'--save', '300', '1',
						])
						valkeyStarted = true
					}

					for (let i = 0; i < 600 && !pgReady(); i++) {
						await new Promise(resolve => setTimeout(resolve, 50))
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
				// Usually already spawned above, in parallel with PostgreSQL.
				if (!valkeySpawnedEarly && !valkeyReady()) {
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
				} else if (!valkeySpawnedEarly) {
					log('reusing the Valkey already on the shared socket')
				}

				for (let i = 0; i < 600 && !valkeyReady(); i++) {
					await new Promise(resolve => setTimeout(resolve, 50))
				}
				if (!valkeyReady()) throw new Error('Valkey did not become ready on the shared socket')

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
	startFrontDoor()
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
	template.port = upstreamPort
	template.clusterLimit = 1
	// All requests come from the local app page over the runtime's unix socket.
	template.enableIpRateLimit = false
	writeFileSync(configFile, yaml.dump(template, { lineWidth: 1000, noRefs: true }))
}

process.env.NODE_ENV = 'production'
process.env.MISSKEY_CONFIG_YML = configFile
process.env.MISSKEY_FILES_DIR = filesDir

if (!cluster.isWorker) {
	// --- Misskey schema ---------------------------------------------------
	// Fast path: with an up-to-date database, TypeORM initialize +
	// runMigrations still costs ~1.9s of every cold start (measured in
	// the VM) only to report "0 applied". Skip it when the database
	// itself proves the shipped migrations are all present: a stamp
	// written after the last full migration records the shipped file
	// list hash plus a fingerprint (count + md5 of migration names)
	// read back from the database. Any mismatch falls through to the
	// full migration run and rewrites the stamp.
	const migrationsStamp = join(serviceRoot, 'migrations-stamp.json')

	const shippedMigrationsHash = (): string =>
		createHash('sha256')
			.update(readdirSync(join(backendDir, 'migration')).filter(name => name.endsWith('.js')).sort().join('\n'))
			.digest('hex')

	const dbMigrationFingerprint = (): string | null => {
		const result = spawnSync(bin('psql'), [
			'-h', pgSocket, '-p', '5432', '-U', 'misskey', '-d', 'misskey_dopame',
			'-tAc', "SELECT count(*) || '|' || coalesce(md5(string_agg(name, ',' ORDER BY name)), 'empty') FROM migrations",
		], { encoding: 'utf8', env: serviceEnv() })
		if (result.status !== 0) return null
		const out = (result.stdout ?? '').trim()
		return /^\d+\|[0-9a-f]{32}$/.test(out) ? out : null
	}

	const migrationsUpToDate = (): boolean => {
		try {
			const stamp = JSON.parse(readFileSync(migrationsStamp, 'utf8')) as { filesHash?: string, fingerprint?: string }
			if (stamp.filesHash !== shippedMigrationsHash() || !stamp.fingerprint) return false
			return dbMigrationFingerprint() === stamp.fingerprint
		} catch {
			return false
		}
	}

	const writeMigrationsStamp = (): void => {
		try {
			const fingerprint = dbMigrationFingerprint()
			if (fingerprint == null) return
			writeFileSync(migrationsStamp, JSON.stringify({ filesHash: shippedMigrationsHash(), fingerprint }))
		} catch {
			// The stamp is only an optimization; failing to write it just
			// means a full migration check on the next start.
		}
	}

	if (migrationsUpToDate()) {
		log('migrations already applied (verified against the database); skipping TypeORM migration check')
	} else {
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
		writeMigrationsStamp()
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

// First-hit warmup: measured in the VM, the first authenticated calls
// after a cold start cost 150-270ms (route JIT + connection-pool warm-up)
// against ~10ms steady state. Fire a few representative requests at the
// worker over its Unix socket as soon as it listens, in the background,
// so the page's first timeline load does not pay that cost. Unauthenticated
// requests (401) still warm the middleware and handler path; failures are
// ignored.
function warmupBackend(): void {
	const socketsDir = process.env.ACDE_APP_SOCKETS
	if (!socketsDir) return
	const socketPath = join(socketsDir, `${upstreamPort}.sock`)
	const requestOnce = (method: string, path: string, body?: string): Promise<number> =>
		new Promise((resolve) => {
			const req = httpRequest(
				{
					socketPath,
					path,
					method,
					headers: body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {},
				},
				(res) => {
					res.resume()
					res.on('end', () => resolve(res.statusCode ?? 0))
				},
			)
			req.on('error', () => resolve(0))
			req.setTimeout(10_000, () => {
				req.destroy()
				resolve(0)
			})
			if (body) req.write(body)
			req.end()
		})

	void (async () => {
		const deadline = Date.now() + 60_000
		let ready = false
		while (!ready && Date.now() < deadline) {
			if (existsSync(socketPath)) {
				ready = (await requestOnce('POST', '/api/meta', '{}')) === 200
			}
			if (!ready) await new Promise(resolve => setTimeout(resolve, 100))
		}
		if (!ready) return
		frontDoorReady = true
		log('front door is ready; forwarding to Misskey')
		const startedAt = Date.now()
		const paths: Array<[string, string, string?]> = [
			['POST', '/api/meta', '{}'],
			['GET', '/'],
			['POST', '/api/i/registry/get-all', '{}'],
			['GET', '/api/emojis'],
			['POST', '/api/notes/timeline', '{"limit":1}'],
			['POST', '/api/i/notifications-grouped', '{}'],
		]
		let count = 0
		for (let round = 0; round < 2; round++) {
			for (const [method, path, body] of paths) {
				await requestOnce(method, path, body)
				count++
			}
		}
		log(`backend warmup: ${count} requests in ${Date.now() - startedAt}ms`)
	})()
}

warmupBackend()

await import(entry)
