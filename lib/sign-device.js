import * as http from 'node:http'
import * as https from 'node:https'
import net from 'node:net'
export const sign_type = 'qsign-device'
const VerboseLevel = { Error: 2, Debug: 5 }
const EMPTY = Buffer.alloc(0)
const MAX_RESPONSE_BYTES = 3 * 1024 * 1024
const httpAgent = new http.Agent({ keepAlive: true })
const httpsAgent = new https.Agent({ keepAlive: true })
const uploaded = new WeakMap()
const recovering = new WeakMap()
const deviceInitialization = new WeakMap()
const preparedIdentity = new WeakMap()
const refreshingPrelogin = new WeakMap()
function endpoint(client, path) {
	// Preserve the base URL query (especially key) for GET probes and POST calls.
	const url = new URL(client.sig.sign_api_addr)
	if (url.pathname.includes('/ws')) throw new Error('qsign-device only supports HTTP, not /ws')
	url.pathname = url.pathname.replace(/\/?$/, '/').replace(/sign\/$/, '') + path
	return url
}
function hex(value, label) {
	if (typeof value === 'string') {
		if (!/^(?:[0-9a-fA-F]{2})+$/.test(value)) throw new Error(`${label} must be hexadecimal bytes`)
		return value.toLowerCase()
	}
	return Buffer.from(value).toString('hex')
}
function common(client) {
	return {
		ver: client.apk.ver,
		fekit_ver: client.apk.fekit_ver,
		qua: client.apk.qua,
		uin: client.uin || 0,
		androidId: client.device.android_id,
		qimei36: client.device.qImei36 || client.device.qImei16 || '',
		guid: hex(client.device.guid, 'device.guid')
	}
}
function compact(value) {
	return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined))
}
function devicePayload(client) {
	const d = client.device
	return compact({
		display: d.display,
		product: d.product,
		device: d.device,
		board: d.board,
		brand: d.brand,
		model: d.model,
		manufacturer: d.manufacturer,
		bootloader: d.bootloader,
		fingerprint: d.fingerprint,
		boot_id: d.boot_id,
		proc_version: d.proc_version,
		baseband: d.baseband,
		sim: d.sim,
		os_type: d.os_type,
		mac_address: d.mac_address,
		ip_address: d.ip_address,
		wifi_bssid: d.wifi_bssid,
		wifi_ssid: d.wifi_ssid,
		imei: d.imei,
		android_id: d.android_id,
		apn: d.apn,
		version: d.version
			? compact({
					incremental: d.version.incremental,
					release: d.version.release,
					codename: d.version.codename,
					sdk: d.version.sdk
				})
			: undefined,
		guid: hex(d.guid, 'device.guid'),
		qImei16: d.qImei16,
		qImei36: d.qImei36,
		mtime: d.mtime
	})
}
function identitySnapshot(client) {
	return JSON.stringify([common(client), devicePayload(client)])
}
async function initializeDevice(client, timeoutMs) {
	const device = client.device
	if (!device || !/^[\da-f]{16}$/i.test(device.android_id ?? '') || hex(device.guid, 'device.guid').length !== 32)
		throw new Error('Device Android ID/GUID is not initialized')
	for (const name of ['id', 'ver', 'fekit_ver', 'qua', 'sdkver'])
		if (typeof client.apk?.[name] !== 'string' || !client.apk[name]) throw new Error(`APK ${name} is not initialized`)
	for (const name of ['model', 'brand', 'product', 'device', 'board', 'display', 'fingerprint'])
		if (typeof device[name] !== 'string' || !device[name]) return false
	if (
		typeof device.version?.release !== 'string' ||
		!device.version.release ||
		typeof device.version.incremental !== 'string' ||
		!device.version.incremental ||
		!Number.isInteger(device.version.sdk)
	)
		return false
	const valid = (value) => typeof value === 'string' && /^[a-z\d]{16,36}$/i.test(value)
	if (!valid(device.qImei16) || !valid(device.qImei36)) {
		if (typeof device.getQIMEI !== 'function') return false
		let pending = deviceInitialization.get(client)
		if (!pending) {
			pending = Promise.resolve().then(() => device.getQIMEI())
			deviceInitialization.set(client, pending)
			const clear = () => {
				if (deviceInitialization.get(client) === pending) deviceInitialization.delete(client)
			}
			void pending.then(clear, clear)
		}
		let timer
		try {
			await Promise.race([
				pending,
				new Promise((_, reject) => {
					timer = setTimeout(() => reject(new Error('Device QIMEI initialization timed out')), timeoutMs)
				})
			])
		} finally {
			clearTimeout(timer)
		}
	}
	return valid(device.qImei16) && valid(device.qImei36)
}
async function refreshPreparedIdentity(client) {
	const active = refreshingPrelogin.get(client)
	if (active) return await active
	const prepared = preparedIdentity.get(client)
	if (!prepared || prepared.key === identitySnapshot(client)) return
	let pending = refreshingPrelogin.get(client)
	if (!pending) {
		preparedIdentity.delete(client)
		pending = prepareToken(client, prepared.options).catch((error) => {
			report(client, 'prelogin identity refresh', error)
			return false
		})
		refreshingPrelogin.set(client, pending)
		const clear = () => {
			if (refreshingPrelogin.get(client) === pending) refreshingPrelogin.delete(client)
		}
		void pending.then(clear, clear)
	}
	await pending
}
function query(url, params) {
	for (const [name, value] of Object.entries(params))
		if (value !== undefined && value !== null) url.searchParams.set(name, String(value))
}
function requestOnce(client, path, params, post, timeoutMs = 20000, signal) {
	const url = endpoint(client, path)
	const payload = post ? Buffer.from(JSON.stringify(params)) : undefined
	if (!post) query(url, params)
	const transport = url.protocol === 'https:' ? https : http
	if (url.protocol !== 'http:' && url.protocol !== 'https:')
		return Promise.reject(new Error(`Unsupported protocol: ${url.protocol}`))
	return new Promise((resolve, reject) => {
		const request = transport.request(
			url,
			{
				method: post ? 'POST' : 'GET',
				agent: url.protocol === 'https:' ? httpsAgent : httpAgent,
				...(signal ? { signal } : {}),
				headers: {
					'User-Agent': `icqq@${client.pkg?.version ?? 'unknown'} (Released on ${client.pkg?.upday ?? 'unknown'})`,
					Accept: 'application/json',
					...(payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {})
				}
			},
			(response) => {
				const chunks = []
				let size = 0,
					overflow = false
				response.on('data', (chunk) => {
					size += chunk.length
					if (size > (signal ? 4096 : MAX_RESPONSE_BYTES)) {
						overflow = true
						resolve({ code: -1, msg: 'API response exceeds size limit' })
						response.destroy()
					} else chunks.push(chunk)
				})
				response.on('end', () => {
					if (overflow) return resolve({ code: -1, msg: 'API response exceeds 3 MiB' })
					const body = Buffer.concat(chunks).toString('utf8')
					try {
						const value = JSON.parse(body)
						if (value && ['number', 'string'].includes(typeof value.code))
							return resolve(signal ? { ...value, httpStatus: response.statusCode } : value)
						resolve({ code: response.statusCode ?? -1, msg: 'API response does not contain code' })
					} catch {
						resolve({
							code: response.statusCode ?? -1,
							msg: `API returned invalid JSON (HTTP ${response.statusCode ?? 0})`
						})
					}
				})
				response.on('error', reject)
				response.on('aborted', () => reject(new Error('API response was aborted')))
			}
		)
		request.setTimeout(timeoutMs, () => request.destroy(new Error('API request timed out')))
		request.on('error', reject)
		if (payload) request.end(payload)
		else request.end()
	})
}
async function api(client, path, params = {}, post = true) {
	for (let attempt = 0; attempt < 3; attempt++) {
		try {
			return await requestOnce(client, path, params, post)
		} catch (error) {
			if (attempt === 2) return { code: -1, msg: error instanceof Error ? error.message : String(error) }
			await new Promise((resolve) => setTimeout(resolve, 200))
		}
	}
	return { code: -1 }
}
async function ensureDevice(client, force = false, options = client.config?.sign_prelogin || {}) {
	if (!(await initializeDevice(client, options.deviceInitTimeoutMs ?? 15000)))
		throw new Error('Device information or QIMEI is not initialized')
	const payload = { ...common(client), device: devicePayload(client) }
	const key = JSON.stringify([endpoint(client, 'device').href, { ...payload, uin: 0 }])
	const previous = uploaded.get(client)
	if (!force && previous?.key === key) return previous.promise
	const promise = (async () => {
		const result = await api(client, 'device', payload)
		if (result.code !== 0) throw new Error(result.msg || `device submission failed: ${result.code}`)
	})()
	uploaded.set(client, { key, promise })
	void promise.catch(() => {
		if (uploaded.get(client)?.promise === promise) uploaded.delete(client)
	})
	return promise
}
async function deviceRequest(client, path, params) {
	const request = { ...params, device: 1 }
	let result = await api(client, path, request)
	if (result.code !== 'DEVICE_REQUIRED' && result.code !== 428) return result
	uploaded.delete(client)
	let recovery = recovering.get(client)
	if (!recovery) {
		recovery = ensureDevice(client, true)
		recovering.set(client, recovery)
		void recovery.then(
			() => {
				if (recovering.get(client) === recovery) recovering.delete(client)
			},
			() => {
				if (recovering.get(client) === recovery) recovering.delete(client)
			}
		)
	}
	await recovery
	result = await api(client, path, request)
	return result
}
function report(client, operation, error) {
	client.emit(
		'internal.verbose',
		`${operation}: ${error instanceof Error ? error.message : String(error)}`,
		VerboseLevel.Error
	)
}
function energySalt(client, cmd) {
	const variant = ['810_2', '810_7'].includes(cmd) ? 1 : ['810_9', '810_a', '810_f'].includes(cmd) ? 2 : 0
	const part = cmd.split('_')[1]
	if (!variant || !/^[0-9a-f]+$/i.test(part ?? '')) throw new Error(`Unsupported energy command: ${cmd}`)
	const guid = Buffer.from(hex(client.device.guid, 'device.guid'), 'hex'),
		sdk = Buffer.from(client.apk.sdkver)
	const prefix = Buffer.alloc(variant === 1 ? 8 : 4)
	if (variant === 1) prefix.writeBigUInt64BE(BigInt(client.uin || 0))
	else prefix.writeInt32BE(Number(client.uin) >> 31)
	const tlv = (value) => {
		const length = Buffer.alloc(2)
		length.writeUInt16BE(value.length)
		return Buffer.concat([length, value])
	}
	const command = Buffer.alloc(4)
	command.writeUInt32BE(parseInt(part, 16))
	return Buffer.concat([prefix, tlv(guid), tlv(sdk), command, ...(variant === 2 ? [Buffer.alloc(4)] : [])])
}
export async function submitDevice() {
	if (!this.sig.sign_api_addr) return false
	try {
		await ensureDevice(this, true)
		return true
	} catch (error) {
		report(this, 'submitDevice', error)
		return false
	}
}
export async function getT544(cmd) {
	let sign = EMPTY
	if (!this.sig.sign_api_addr || !this.apk.fekit_ver) return this.generateT544Packet(cmd, sign)
	try {
		await refreshPreparedIdentity(this)
		await ensureDevice(this)
		let result = await deviceRequest(this, 'custom_energy', {
			...common(this),
			data: cmd,
			salt: energySalt(this, cmd).toString('hex')
		})
		if (result.code !== 0)
			result = await deviceRequest(this, 'energy', { ...common(this), data: cmd, version: this.apk.sdkver })
		if (result.code !== 0) throw new Error(result.msg || `energy failed: ${result.code}`)
		const data = result.data
		sign = Buffer.from(typeof data === 'string' ? data : data?.sign || '', 'hex')
		if (typeof data?.t553 === 'string') this.sig.t553 = Buffer.from(data.t553, 'hex')
	} catch (error) {
		report(this, 'getT544', error)
	}
	return this.generateT544Packet(cmd, sign)
}
export async function getSign(cmd, seq, body) {
	if (!this.sig.sign_api_addr || !this.apk.fekit_ver) return EMPTY
	const started = process.hrtime.bigint()
	try {
		await refreshPreparedIdentity(this)
		await ensureDevice(this)
		const result = await deviceRequest(this, 'sign', { ...common(this), cmd, seq, buffer: body.toString('hex') })
		if (result.code !== 0) throw new Error(result.msg || `sign failed: ${result.code}`)
		const data = result.data || {},
			packet = this.generateSignPacket(data.sign, data.token, data.extra)
		const callbacks = data.ssoPacketList || data.requestCallback || []
		if (callbacks.length)
			void this.ssoPacketListHandler(callbacks).catch((error) => report(this, 'sign callback', error))
		const elapsed = Number(process.hrtime.bigint() - started) / 1e6
		this.emit('internal.verbose', `getSign:${cmd} seq:${seq} result(${elapsed.toFixed(1)}ms)`, VerboseLevel.Debug)
		return packet
	} catch (error) {
		report(this, 'getSign', error)
		return EMPTY
	}
}
export async function requestSignToken() {
	if (!this.sig.sign_api_addr || !this.apk.fekit_ver) return []
	try {
		await ensureDevice(this)
		const result = await deviceRequest(this, 'request_token', common(this))
		if (result.code !== 0) throw new Error(result.msg || `request_token failed: ${result.code}`)
		return result.data?.ssoPacketList || result.data?.requestCallback || (Array.isArray(result.data) ? result.data : [])
	} catch (error) {
		report(this, 'requestSignToken', error)
		return []
	}
}
export async function submitSsoPacket(cmd, callbackId, body) {
	if (!this.sig.sign_api_addr || !this.apk.fekit_ver) return []
	try {
		await ensureDevice(this)
		const result = await deviceRequest(this, 'submit', {
			...common(this),
			cmd,
			callbackId,
			buffer: body.toString('hex')
		})
		if (result.code !== 0) throw new Error(result.msg || `submit failed: ${result.code}`)
		const callbacks =
			result.data?.ssoPacketList || result.data?.requestCallback || (Array.isArray(result.data) ? result.data : [])
		if (callbacks.length) await this.ssoPacketListHandler(callbacks)
		return callbacks
	} catch (error) {
		report(this, 'submitSsoPacket', error)
		return []
	}
}
export async function getApiQQVer() {
	if (!this.sig.sign_api_addr) return this.config.ver
	try {
		const result = await api(this, 'ver', {}, false)
		if (result.code === 0)
			for (const ver of result.data?.[this.apk.id] || [])
				if (this.getApkInfoList(this.config.platform).some((apk) => apk.ver === ver || apk.version === ver)) return ver
	} catch (error) {
		report(this, 'getApiQQVer', error)
	}
	return this.config.ver
}
export async function getCmdWhiteList() {
	try {
		if (this.sig.sign_api_addr) {
			const result = await api(
				this,
				'cmd_whitelist',
				{ ver: this.apk.ver, fekit_ver: this.apk.fekit_ver, uin: this.uin || 0 },
				false
			)
			if (result.code === 0 && result.data?.list?.length) return result.data.list
		}
	} catch (error) {
		report(this, 'getCmdWhiteList', error)
	}
	return this.defaultCmdWhiteList
}
export async function apiPing(pathname = 'ping') {
	if (!this.sig.sign_api_addr) return { code: -1 }
	try {
		return await api(this, pathname, {}, false)
	} catch (error) {
		report(this, 'apiPing', error)
		return { code: -1 }
	}
}

// Prelogin forwards server-built frames over a connection on this machine.
// No icqq private symbols, online flags, credentials or package files are changed.
export const deviceSigner = {
	sign_type,
	submitDevice,
	getT544,
	getSign,
	requestSignToken,
	submitSsoPacket,
	getApiQQVer,
	getCmdWhiteList,
	apiPing
}

async function connectAnonymous(options) {
	const hosts = options.ssoHost ? [options.ssoHost] : ['msfwifi.3g.qq.com', '157.148.54.20']
	let lastError
	for (const host of hosts) {
		try {
			return await new Promise((resolve, reject) => {
				const socket = net.createConnection({ host, port: options.ssoPort ?? 14000 })
				socket.setTimeout(options.timeoutMs ?? 15000)
				const fail = (error) => {
					socket.destroy()
					reject(error)
				}
				socket.once('error', fail)
				socket.once('timeout', () => fail(new Error('Prelogin QQ connection timed out')))
				socket.once('connect', () => {
					socket.removeListener('error', fail)
					// Retain an error handler between exchanges; exchange() has its own rejection handler.
					socket.on('error', () => {})
					resolve(socket)
				})
			})
		} catch (error) {
			lastError = error
		}
	}
	throw lastError
}

function decodeFrame(hexFrame) {
	if (typeof hexFrame !== 'string' || !/^(?:[\da-f]{2})+$/i.test(hexFrame))
		throw new Error('Invalid prelogin wire bytes')
	const wire = Buffer.from(hexFrame, 'hex')
	if (wire.length < 15 || wire.length > 1048576 || wire.readUInt32BE(0) !== wire.length)
		throw new Error('Invalid prelogin wire size')
	return wire
}

function exchangeFrame(socket, wire, timeoutMs) {
	return new Promise((resolve, reject) => {
		let pending = Buffer.alloc(0)
		const timer = setTimeout(() => fail(new Error('Prelogin QQ response timed out')), timeoutMs)
		const cleanup = () => {
			clearTimeout(timer)
			socket.off('data', receive)
			socket.off('error', fail)
			socket.off('close', closed)
		}
		const fail = (error) => {
			cleanup()
			socket.destroy()
			reject(error)
		}
		const closed = () => fail(new Error('Prelogin QQ connection closed'))
		function receive(chunk) {
			pending = Buffer.concat([pending, chunk])
			if (pending.length > 1048576) return fail(new Error('Prelogin response exceeds 1 MiB'))
			if (pending.length < 4) return
			const length = pending.readUInt32BE(0)
			if (length < 15 || length > 1048576 || pending.length > length)
				return fail(new Error('Invalid prelogin response frame'))
			if (pending.length === length) {
				cleanup()
				resolve(pending)
			}
		}
		socket.on('data', receive)
		socket.once('error', fail)
		socket.once('close', closed)
		socket.write(wire)
	})
}

async function detectMode(client, timeoutMs) {
	try {
		const response = await requestOnce(client, '', {}, false, timeoutMs, AbortSignal.timeout(timeoutMs))
		const mode = response.data?.mode
		if (response.httpStatus === 200 && Number(response.code) === 0 && Number.isInteger(mode) && mode >= 0 && mode <= 2)
			return mode
	} catch {
		/* Older services may have no JSON homepage; keep capability discovery. */
	}
	return undefined
}
export async function prepareToken(client, options = {}) {
	preparedIdentity.delete(client)
	const timeout = options.probeTimeoutMs ?? 2500
	const mode = await detectMode(client, timeout)
	// Device upload is common to all token modes, including disabled/unsupported prelogin.
	await ensureDevice(client, false, options)
	if (mode === 1 || mode === 2 || options.prelogin === false || client.config?.sign_prelogin === false) return false
	const probe = await requestOnce(client, 'request_token_prelogin', {}, false, timeout, AbortSignal.timeout(timeout))
	// New servers expose a read-only capability; the first release answered GET with 405.
	if (
		!(probe.httpStatus === 200 && Number(probe.code) === 0 && probe.data?.supported === true) &&
		!(probe.httpStatus === 405 && Number(probe.code) === 405)
	)
		return false
	// Keep a consistent snapshot throughout config -> token; older servers use /device binding.
	const deviceInfo = probe.data?.deviceInfo === true ? devicePayload(client) : undefined
	const identity = common(client)
	const key = identitySnapshot(client)
	await ensureDevice(client)
	let result = await deviceRequest(client, 'request_token_prelogin', {
		...identity,
		...(deviceInfo ? { deviceInfo } : {})
	})
	// Disabled switch, other token modes and old servers keep their existing login behavior.
	if (Number(result.code) === 404) return false
	let socket
	try {
		for (let round = 0; round < 4; round++) {
			if (Number(result.code) !== 0) throw new Error(result.msg || `prelogin failed: ${result.code}`)
			const list = result.data?.ssoPacketList
			if (typeof result.data?.ready !== 'boolean' || !Array.isArray(list))
				throw new Error('Incomplete prelogin exchange')
			if (result.data.ready === true) {
				if (list.length) throw new Error('Inconsistent prelogin response')
				if (identitySnapshot(client) !== key) throw new Error('Device identity changed during prelogin')
				preparedIdentity.set(client, { key, options: { ...options } })
				return true
			}
			if (list.length !== 1) throw new Error('Incomplete prelogin exchange')
			const packet = list[0]
			if (
				!packet ||
				!/^trpc\.o3\.ecdh_access\.EcdhAccess\.(SsoEstablishShareKey|SsoSecureAccess)$/.test(packet.cmd) ||
				!Number.isInteger(packet.callbackId) ||
				packet.callbackId < 1 ||
				packet.callbackId > 0xffffffff
			)
				throw new Error('Unexpected prelogin callback')
			const wire = decodeFrame(packet.wire)
			socket ??= await connectAnonymous(options)
			const response = await exchangeFrame(socket, wire, options.timeoutMs ?? 15000)
			result = await deviceRequest(client, 'request_token_prelogin', {
				...identity,
				...(deviceInfo ? { deviceInfo } : {}),
				cmd: packet.cmd,
				callbackId: packet.callbackId,
				buffer: response.toString('hex')
			})
		}
		throw new Error('Prelogin exchange exceeded round limit')
	} finally {
		socket?.destroy()
	}
}

export function tokenCallback(packet) {
	return /^trpc\.o3\.ecdh_access\.EcdhAccess\.(SsoEstablishShareKey|SsoSecureAccess|SsoSecureA2Access|SsoSecureA2Establish)$/.test(
		packet?.cmd ?? ''
	)
}
