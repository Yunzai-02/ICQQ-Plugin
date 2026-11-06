import { Client, Platform } from 'icqq'
import { readFileSync } from 'node:fs'

const deviceFile = new URL('../data/device.json', import.meta.url)
const supportsCustomApk = (platform) =>
	platform === Platform.Android || platform === Platform.aPad
const isPositiveInteger = (value) => Number.isSafeInteger(value) && value > 0
const isVersionString = (value) => typeof value === 'string' && value.trim().length > 0

function readCustomApks(platform) {
	if (!supportsCustomApk(platform)) return []
	let content
	try {
		content = readFileSync(deviceFile, 'utf8')
	} catch (err) {
		if (err.code === 'ENOENT') return []
		throw err
	}
	const list = JSON.parse(content.replace(/^\uFEFF/, ''))
	if (!Array.isArray(list))
		throw new Error('ICQQ-Plugin/data/device.json 必须是协议版本数组')
	for (const [index, info] of list.entries()) {
		if (!info || typeof info !== 'object' || Array.isArray(info) ||
			!isVersionString(info.ver) || !isVersionString(info.version) || !isPositiveInteger(info.subid))
			throw new Error(`ICQQ-Plugin/data/device.json 第 ${index + 1} 项必须包含 ver、version 和正整数 subid`)
		if (platform === Platform.aPad && !isPositiveInteger(info.apad_subid))
			throw new Error(`ICQQ-Plugin/data/device.json 第 ${index + 1} 项必须包含正整数 apad_subid`)
	}
	return list
}

/** 自定义版本优先，同版本覆盖，其余内置版本保留。 */
function mergeApks(builtins, custom, platform) {
	const byVer = new Map(builtins.map((apk) => [apk.ver, apk]))
	const byVersion = new Map(builtins.map((apk) => [apk.version, apk]))
	const versions = new Set(custom.map((apk) => apk.ver))
	const fullVersions = new Set(custom.map((apk) => apk.version))
	const tablet = platform === Platform.aPad
	const overrides = custom.map((apk) => ({
		...(byVer.get(apk.ver) || byVersion.get(apk.version) || builtins[0]),
		...apk,
		subid: tablet ? apk.apad_subid : apk.subid,
		display: tablet ? 'aPad' : 'Android'
	}))
	return overrides.concat(builtins.filter((apk) => !versions.has(apk.ver) && !fullVersions.has(apk.version)))
}

/** 在设备初始化前注入全局协议，保留每个账号原有的手机/平板类型。 */
export class ICQQClient extends Client {
	constructor(options) {
		const opts = { ...options }
		const platform = opts.platform ?? Platform.Android
		opts.custom_apks = readCustomApks(platform)
		super(opts)
		if (opts.custom_apks.length) this.config.ver = this.apk.ver
	}

	getApkInfoList(platform) {
		const apks = super.getApkInfoList(platform)
		const custom = this.config.custom_apks
		return custom?.length && supportsCustomApk(platform) ? mergeApks(apks, custom, platform) : apks
	}
}
