# Cloudflare 部署

生产域名：`https://fuckbms.com/`；Workers Static Assets 项目：`fuckbms`；代码分支：`main`。

提交到 `main` 或向 `main` 发起 PR 会运行 GitHub Actions 网页检查。检查使用 Node.js 22 执行依赖安装、类型检查、单元测试和生产构建，无需部署凭证。

本地验证生产构建时，在本目录运行以下命令。

```sh
npm ci
npm run typecheck
node --test --test-force-exit 'tests/*.test.mjs'
python3 -B -m unittest discover -s tests -p 'test_publish.py'
npm run build
npm exec --yes --package=wrangler@4.164.0 -- wrangler deploy --dry-run
```

GitHub Actions 支持 `concurrency.queue: max`。用 actionlint 1.7.12 本地检查时，仅忽略该版本对这个字段的兼容性诊断。

```sh
actionlint -ignore '^unexpected key "queue" for "concurrency" section\.'
```

生产部署由下方的 GitHub Actions 流程统一执行，使用正式构建 `dist`。演示构建 `dist-preview` 仅用于预览。

高德骑行导航使用 Worker 的 `AMAP_JS_KEY` 和 `AMAP_SECURITY_JS_CODE` 密钥绑定。首次配置时用 Wrangler 安全输入两项密钥，后续部署复用绑定。`wrangler.jsonc` 保存项目、产物目录与自定义域名路由；Cloudflare 自动配置域名解析与证书。最初创建的 Pages 项目 `fuckbms` 保留为备用地址 `https://fuckbms.pages.dev/`，不绑定生产域名。浏览器天地图 Key 从未提交的 `.env.local` 或构建环境 `VITE_TIANDITU_BROWSER_TK` 读取，需要在天地图控制台允许生产域名；不要将服务器凭证放入 `VITE_` 环境变量。

APK 的高德骑行复用 `/_AMapService/`。APK 的天地图底图通过 `/_NavigationTiles/` 获取，由 Worker 密钥绑定 `TIANDITU_PROXY_TK` 持有已为 Android 导航配置的天地图服务凭据。首次部署此入口前，用 Wrangler 的密钥输入配置该绑定。

- 瓦片路径是 `/_NavigationTiles/{z}/{x}/{y}.png`，仅接受 GET 和整数坐标，`1 ≤ z ≤ 18`，`0 ≤ x,y < 2^z`，无查询参数。
- 成功的 PNG 响应允许 HTTP 缓存 24 小时。Worker 未配置额外边缘缓存。失败响应不可缓存。Android 在设备上最多保留 160 张瓦片，下载失败时继续显示线路和转向指引。
- 上线验收请求 `/_NavigationTiles/16/53955/24846.png`，应返回 HTTP 200、`image/png` 和 256×256 瓦片。再用最终 APK 的 `riding-tiles` Android 联调核对真实地理编码、普通骑行路线和底图。

网页蓝牙使用访问者电脑或手机的适配器，需要浏览器支持并手动授权。Wi-Fi 连接通过浏览器访问 ESP32 的实际局域网地址，需要网络可达、跨域响应和本地网络权限。Cloudflare 只托管网页，不转发用户局域网设备请求。

普通网页构建仍会复制 `public/apk/` 与 `public/firmware/`，生产发布按下方流程读取 `updates` 中已验收的分发文件。生成目录不得混入本地测试证书、私钥或 `.env` 文件。

## GitHub 和 Cloudflare 双链路

App、固件和网页更新详情都提供 Cloudflare / GitHub 选择；点击卡片或切换链路不会下载。手动检查只使用所选链路，失败可切换重试。网页与原生签名资源的后台检查按 Cloudflare → GitHub 回退。下载并校验成功后才标记可应用，查看详情不自动安装、重启或刷写。

Cloudflare 使用本域名；GitHub 使用独立 `updates` 分支的 Raw 地址：`https://raw.githubusercontent.com/wintsa123/espBmsSetting/updates/`。`main` 保存源码，`updates` 保存构建发布产物和来源记录；两个链路上传同一个 `dist`，`apk/latest.json`、`firmware/firmware.json` 和 `web-update.json` 的相对路径始终落在所选镜像内。

## GitHub Actions 生产发布

- **网页发布**。给 `main` 上的提交打一个新的 `web-vX.Y.Z` 标签并推送。`Publish production` 校验标签并构建网站，将签名清单和资源发到 `web/v2/`。工作流从 ESP `main` 读取 `dashboard-update.json` 和 `scripts/package-web-update.py`。首次校验新私钥与配置公钥的匹配关系，后续另验证两份已发布的 v2 签名清单。v2 OTA 要求 App code 至少为 17。旧版 `web/`、`apk/` 与固件资源由 `updates` 原样复用。
- **Android 发布**。ESP 仓将 `two-wheel-control.apk` 和 `apk-latest.json` 上传到公开的 `android-vX.Y.Z` Release。JSON URL 为 `/apk/v2/two-wheel-control-<code>.apk`。Web 每小时在第 17 和 47 分钟（UTC）轮询，同时保留 `android-release` 类型的 `repository_dispatch`，其 `client_payload` 传入 `tag`。校验包名 `com.fuckingbms.cast.v2`、证书、版本、SHA-256 和大小后更新 `apk/v2/latest.json` 并保留历史文件。定时发现不需要 ESP 仓配置跨仓库 Token。缺少 Cloudflare 部署凭据时定时任务直接跳过。
- **暂存与恢复**。所有触发器共用 `web-production` 队列。Cloudflare 和 `updates` 使用 `production-staging` 的同一份产物。可重跑原工作流恢复发布。定时任务优先复用暂存的 v2 产物，下一轮再检查新 APK。迁移前的暂存发布继续由原工作流重试。
- **下载兼容**。浏览器先读取 `apk/v2/latest.json`，收到 404 时从同一镜像读取 `apk/latest.json`。原生桥回报 `com.fuckingbms.cast.v2` 时使用 v2，旧版安装继续使用旧清单。

首次配置 GitHub 时，应创建 `web-production` 环境，将部署分支限定为 `main`，并用标签规则集限制 `web-v*` 的创建、更新和删除权限。生产环境使用以下凭证和配置。

- `CLOUDFLARE_API_TOKEN` 使用目标账户的 Workers 部署权限，并允许管理 `fuckbms.com` 上 `wrangler.jsonc` 声明的自定义域名路由。`CLOUDFLARE_ACCOUNT_ID` 指定同一 Cloudflare 账户。Worker 已有的运行时密钥继续由 Cloudflare 持有。
- `WEB_SIGNING_KEY` 保存与 ESP `main` 中 Android v2 公钥匹配的 PEM 私钥。网页发布使用此密钥。
- `VITE_TIANDITU_BROWSER_TK` 是网页构建时使用的浏览器 Key。生产域名须在天地图控制台获准使用该 Key。
- Web 仓的 `GITHUB_TOKEN` 用于推进 `production-staging` 和 `updates`。分支规则需允许该工作流快进推送。

Cloudflare 由 Worker 直接响应签名包的 `index.html`，避免原生下载器因重定向拒绝更新。签名包两侧使用相同的资源内容。设备固件仍按现有清单分发，固件烧录和硬件验收独立执行。
