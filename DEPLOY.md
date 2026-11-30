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

- **网页发布**。给 `main` 中已合并的网页提交打一个新标签 `web-vX.Y.Z` 并推送。`Web release tag` 只发送信号，`Publish production` 从默认分支核对标签指向、确认源码来自 `main`，并要求标签版本和源码进度均未倒退。首次网页发布须给当时的 `main` 最新提交打标签。发布使用 npm 锁文件构建网页，保留 `updates` 已发布的 `apk/`、`firmware/` 和历史 `web/` 资源。它从 ESP 仓 `main` 读取 `scripts/package-web-update.py` 与 APK 的公钥配置，核对私钥、公钥以及两个当前线上签名清单的签名。新 OTA 序列高于已有网页和 APK 内置序列，最低 App 版本沿用两个当前已发布的签名清单，目前为 code 8。两份清单分别绑定各自镜像的资源 URL。
- **APK-only 发布**。ESP 仓先验证 APK 签名，再在 `wintsa123/esp32BMSGPS` 的 `android-vX.Y.Z` GitHub Release 上传 `two-wheel-control.apk` 和 `apk-latest.json`。然后向本仓库发送 `repository_dispatch`，事件类型为 `android-release`，`client_payload` 为 `{"tag":"android-vX.Y.Z"}`。生产任务按固定仓库和资产名下载，核对版本名、版本号、分发路径、字节数和 SHA-256，再用 `apksigner` 验证已发布 App 的签名证书指纹。`updates/.publication.json` 提供已发布的网页源码提交，供 Wrangler 读取匹配的 Worker 和配置。首次使用需先发一个网页标签来记录该提交。APK 发布原样复用 `updates` 的网页、固件和签名 OTA，保留其他版本的 APK 文件，并更新 `/apk/两轮智控.apk` 兼容路径。Android 构建读取 `updates` 时可排除 `.publication.json`，直接使用保留原序列的 `web-update.json`。
- **串行与恢复**。两种发布共用 `web-production` 队列。任务先将唯一的产物提交到 `production-staging`，再将同一份分发文件部署到 Cloudflare 并推进 GitHub `updates`。`.publication.json` 仅用于 GitHub 分支记录。跨服务发布可能短暂出现版本差异；Cloudflare 或 GitHub 任一步失败后，重跑同一条 `Publish production`，流程复用暂存提交，直到两个渠道都完成。其他发布会等待当前任务退出，若发现前次失败留下的暂存提交则退出并提示补齐。保持 `production-staging` 与 `updates` 由这条流程独占写入。

首次配置 GitHub 时，应创建 `web-production` 环境，将部署分支限定为 `main`，并用标签规则集限制 `web-v*` 的创建、更新和删除权限。生产环境使用以下凭证和配置。

- `CLOUDFLARE_API_TOKEN` 使用目标账户的 Workers 部署权限，并允许管理 `fuckbms.com` 上 `wrangler.jsonc` 声明的自定义域名路由。`CLOUDFLARE_ACCOUNT_ID` 指定同一 Cloudflare 账户。Worker 已有的运行时密钥继续由 Cloudflare 持有。
- `WEB_SIGNING_KEY` 保存与目前 Android 信任公钥匹配的 PEM 私钥。网页发布使用此密钥签名。APK-only 发布可以直接使用两个已签名的网页清单。私钥保存在 GitHub 环境密钥中。
- `WEB_OTA_MIN_APP_VERSION_CODE` 可作为 `web-production` 环境变量显式调整兼容范围，值不得超过当前已发布 APK 的 `versionCode`。
- `VITE_TIANDITU_BROWSER_TK` 是网页构建时使用的浏览器 Key。生产域名须在天地图控制台获准使用该 Key。
- 生产任务用 Web 仓的 `GITHUB_TOKEN` 同步 `production-staging` 与 `updates`。仓库规则需允许该工作流用快进推送这两个分支。ESP 仓使用具备 Web 仓 `Contents: write` 权限的 GitHub App 安装令牌或细粒度 PAT 发送跨仓库 dispatch，凭证放在 ESP 仓。

Cloudflare 由 Worker 直接响应签名包的 `index.html`，避免原生下载器因重定向拒绝更新。签名包两侧使用相同的资源内容。设备固件仍按现有清单分发，固件烧录和硬件验收独立执行。
