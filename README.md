<div align="center">

# TRSS-Yunzai ICQQ Plugin

TRSS-Yunzai ICQQ Bot 适配器 插件

[![访问量](https://visitor-badge.glitch.me/badge?page_id=TimeRainStarSky.Yunzai-ICQQ-Plugin&right_color=red&left_text=访%20问%20量)](https://github.com/TimeRainStarSky/Yunzai-ICQQ-Plugin)
[![Stars](https://img.shields.io/github/stars/TimeRainStarSky/Yunzai-ICQQ-Plugin?color=yellow&label=收藏)](../../stargazers)
[![Downloads](https://img.shields.io/github/downloads/TimeRainStarSky/Yunzai-ICQQ-Plugin/total?color=blue&label=下载)](../../archive/main.tar.gz)
[![Releases](https://img.shields.io/github/v/release/TimeRainStarSky/Yunzai-ICQQ-Plugin?color=green&label=发行版)](../../releases/latest)

[![访问量](https://profile-counter.glitch.me/TimeRainStarSky-Yunzai-ICQQ-Plugin/count.svg)](https://github.com/TimeRainStarSky/Yunzai-ICQQ-Plugin)

</div>

## 安装教程

1. 准备：[TRSS-Yunzai](../../../Yunzai)
2. 输入：`git clone https://github.com/Yunzai-02/ICQQ-Plugin ./plugins/ICQQ-Plugin`
3. 输入：`#QQ签名[签名服务器地址]`
4. 输入：`#QQ设置QQ号:密码:登录设备`

## 安装 ICQQ

```bash
npm login --scope=@icqqjs --auth-type=legacy --registry=https://npm.pkg.github.com

# 回车，根据提示登录github

UserName: # 你的github账号 请填写小写
Password: # 前往 https://github.com/settings/tokens/new  获取，scopes勾选 read:packages
E-Mail: # 你的公开邮箱地址
```

```sh
cd plugins/ICQQ-Plugin

pnpm add icqq@npm:@icqqjs/icqq
```

## 格式示例

- 密码登录：QQ号 `114514` 密码 `1919810` 登录设备 `安卓手机(1)/平板(2)`

```
#QQ设置114514:1919810:2
```

- 扫码登录：QQ号 `114514` 登录设备 `安卓手表(3)`

```
#QQ设置114514::3
```

## 使用教程

- #QQ账号
- #QQ设置 + `QQ号:密码(留空扫码):登录设备:版本号:独立签名地址`
- #QQ签名 + `签名服务器地址`
- #QQ白名单（别名：`#QQ更新白名单`、`#QQ刷新白名单`）：从各账号当前签名地址获取不带 `ver` 的全量默认白名单并更新 `signCmd`

### qsign-device 签名服务

全局签名地址和账号的独立签名地址默认使用 `qsign-device` HTTP 接口。例如全局设置：

```
#QQ签名 https://sign.example.com/?key=YOUR_KEY
```

签名服务使用 ICQQ 原有接口时，在地址上加 `sign_type=icqq`。对使用该地址的账号重新登录即可生效。使用 QQ 9.3.60 时，账号版本号填 `9.3.60`。

## 配置项

配置文件：`config/ICQQ.yaml`

- `reconnect.enable`：掉线自动重连开关，默认 `true`
- `reconnect.kickoff`：被踢下线时是否自动重连，默认 `true`（其他设备登录会互相顶号）
- `reconnect.interval`：首次重连等待秒数，之后指数递增，默认 `5`
- `reconnect.max_interval`：重连等待上限秒数，默认 `300`
- `reconnect.max_attempts`：主动重连次数上限，`0` 为不限，默认 `0`
- `reconnect.notify_interval`：批量状态通知合并窗口秒数，`0` 为不合并，默认 `10`

### 全局自定义协议

编辑插件目录的 `data/device.json`（即 `plugins/ICQQ-Plugin/data/device.json`），填写 JSON 数组，每项为一个协议版本。重启后统一应用于所有安卓手机（1）和平板（2）账号，无需逐个修改账号。平板自动使用 `apad_subid`，其他设备类型保持原有协议。删除该文件或设为 `[]` 可关闭覆盖。

```json
[
	{
		"name": "A9.3.60.e79a986c",
		"version": "9.3.60.41075",
		"ver": "9.3.60",
		"subid": 537389183,
		"apad_subid": 537389222,
		"qua": "V1_AND_SQ_9.3.60_16070_YYB_D",
		"channel": "GuanWang",
		"sdkver": "6.0.0.2591",
		"buildtime": 1784552169,
		"ssover": 22,
		"fekit_ver": "8.609.1086"
	}
]
```

插件在客户端初始化前 hook 协议列表，公共字段继承 ICQQ 内置协议。数组条目的 `ver` 或 `version` 与内置版本相同时覆盖该版本，否则新增版本；其他内置版本仍可选择。账号指定版本号时从合并后的列表匹配，未指定或未匹配时使用自定义数组第一项。添加版本时继续向数组追加对象；将希望默认使用的版本放在第一项。签名服务需支持配置的版本。
