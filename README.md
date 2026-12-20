# Pixiv Proxy

运行在 Cloudflare Workers 上的 Pixiv 图片与 API 反代，支持图片 CDN（含 Ugoira 动图 `.zip`）、App API、OAuth 和 Web 节点，可配合 [PixEz Flutter](https://github.com/Notsfsssf/pixez-flutter)、[Pixiv-Shaft](https://github.com/CeuiLiSA/Pixiv-Shaft)、[Pixiv-Viewer](https://github.com/asadahimeka/pixiv-viewer) 等客户端使用。

> 仅用于个人学习与合法用途，请遵守 Pixiv 服务条款及相关法律法规。

## 核心特性

- 上游响应流式透传，不在 Worker 内存中缓冲大图或动图压缩包。
- 图片请求默认在浏览器和 Cloudflare 边缘缓存 30 天（`public, max-age=2592000, immutable`），支持 `206 Partial Content` 分片下载与 `304 Not Modified` 协商缓存。
- API 与 OAuth 响应强制 `CDN-Cache-Control: no-store`，并原样透传上游 `4xx`/`5xx` JSON 错误体，不影响客户端刷新 Token。
- 图片请求自动补充 `Referer: https://www.pixiv.net/`，只透传 `Range`、`If-Range`、`If-None-Match`、`If-Modified-Since`、`Accept`、`Accept-Encoding`、`User-Agent`，不转发 `Cookie` 和 `Authorization`；API 请求保留客户端头（`Authorization`、`App-OS`、`X-Client-Time`、`X-Client-Hash` 等），剥离 hop-by-hop 头和浏览器 `Origin`。
- 域名、路径前缀、HTTP 方法均走 `Set` / `Map` 白名单校验，过滤多层编码路径穿越，校检图片扩展名和上游 `Content-Type`；重定向限制在同类别白名单域名内（最多 3 次），跨主机跳转时自动剥离 `Authorization` 和 `Cookie`。
- 开启全跨域 CORS，并在部署配置中启用了 Workers Logs 与 Traces 采样。

## 支持的节点与路由规则

| 类别 | 目标域名 | 简写前缀 | 允许方法 | 缓存策略 |
| --- | --- | --- | --- | --- |
| 图片 CDN | `i.pximg.net`<br>`s.pximg.net`<br>`imp.pixiv.net`<br>`source.pixiv.net` | `img-original`、`img-master`、`c`、`custom-thumb`、`novel-img`、`img-zip-ugoira`、`user-profile`、`novel-cover`、`novel-cover-master`、`background`（转发至 `i.pximg.net`）<br>`common`（转发至 `s.pximg.net`） | `GET`、`HEAD`、`OPTIONS` | 边缘与浏览器缓存 30 天（`immutable`） |
| App API | `app-api.pixiv.net` | `v1`、`v2`、`v3`、`web`、`api`、`pixiv-app-api`（转发至 `app-api.pixiv.net`） | `GET`、`HEAD`、`POST`、`PUT`、`DELETE`、`PATCH`、`OPTIONS` | `CDN-Cache-Control: no-store` |
| OAuth & Web | `oauth.secure.pixiv.net`<br>`accounts.pixiv.net`<br>`www.pixiv.net`<br>`touch.pixiv.net` | `auth`、`pixiv-oauth`（转发至 `oauth.secure.pixiv.net`） | `GET`、`HEAD`、`POST`、`PUT`、`DELETE`、`PATCH`、`OPTIONS` | `CDN-Cache-Control: no-store` |

图片节点允许的扩展名：`.jpg`、`.jpeg`、`.png`、`.gif`、`.webp`、`.avif`、`.bmp`、`.zip`（Ugoira 动图）。

## URL 用法

将下面的 `<WORKER_HOST>` 换成你的 Worker 域名（例如 `pixiv.example.com`）。

### 1. 完整域名模式

路径第一段直接写目标域名：

```text
# 图片 / Ugoira 动图
https://<WORKER_HOST>/i.pximg.net/img-original/img/2026/01/01/00/00/00/12345678_p0.jpg
https://<WORKER_HOST>/i.pximg.net/img-zip-ugoira/img/2026/01/01/00/00/00/12345678_ugoira600x600.zip
https://<WORKER_HOST>/s.pximg.net/common/images/no_profile.png

# App API
https://<WORKER_HOST>/app-api.pixiv.net/v1/illust/detail?illust_id=12345678
https://<WORKER_HOST>/app-api.pixiv.net/v2/illust/ranking?mode=day

# OAuth
https://<WORKER_HOST>/oauth.secure.pixiv.net/auth/token
```

### 2. 简写模式

省去域名，按路径前缀自动转发：

```text
# 图片（-> i.pximg.net）
https://<WORKER_HOST>/img-original/img/2026/01/01/00/00/00/12345678_p0.jpg
https://<WORKER_HOST>/img-master/img/2026/01/01/00/00/00/12345678_p0_master1200.jpg
https://<WORKER_HOST>/img-zip-ugoira/img/2026/01/01/00/00/00/12345678_ugoira600x600.zip

# App API（-> app-api.pixiv.net）
https://<WORKER_HOST>/v1/illust/detail?illust_id=12345678
https://<WORKER_HOST>/v1/search/illust?word=初音未来

# OAuth（-> oauth.secure.pixiv.net）
https://<WORKER_HOST>/auth/token
```

## 客户端集成

### PixEz Flutter

1. 打开「更多 > 偏好设置 > 网络」。
2. 点开「图片来源」，填纯域名（不带 `https://` 和路径）：
   ```text
   <WORKER_HOST>
   ```
   PixEz 会把 `i.pximg.net` 替换成这个域名，走图片简写路由。
3. 「连接方式」和「高级设置」按自己的网络环境保持默认或另行调整即可。

### Pixiv-Shaft

1. 打开「设置」，找到图片源 / 图片加速代理，切到「自定义反代」。
2. 填带协议的完整前缀（末尾不加 `/`）：
   ```text
   https://<WORKER_HOST>
   ```
   Shaft 会把 `i.pximg.net` 和 `s.pximg.net` 都改写到该前缀下。Worker 已适配它的插画、动图、小说原尺寸封面（`novel-cover-master`）以及 `s.pximg.net` 默认头像和表情（`common`）。
3. 保存后杀掉后台并重启 App。

### Pixiv-Viewer

[Pixiv-Viewer](https://github.com/asadahimeka/pixiv-viewer) 的自定义图床和 AppAPI 代理都可以直接接这个 Worker：

- 自定义图床（`PXIMG_PROXY`）：填纯域名 `<WORKER_HOST>`。
- AppAPI 代理（`APP_API_PROXY`）：同样填纯域名 `<WORKER_HOST>`，Worker 已兼容 `/pixiv-app-api/...` 和 `/pixiv-oauth/...` 路径别名。

## 本地开发与测试

需要 Node.js 22.18+ 和 `pnpm`：

```bash
pnpm install
pnpm test -- --run
pnpm run dev
```

## 部署到 Cloudflare Workers

### 方式一：网页控制台手动部署

[`src/index.js`](./src/index.js) 是零依赖的单文件 ES Module，不用打包，可以直接复制粘贴：

1. 登录 [Cloudflare Dashboard](https://dash.cloudflare.com/)，进入 Workers & Pages。
2. 新建一个 Worker（如 `pixiv-proxy`）并先点 Deploy。
3. 点 Edit code，把 [`src/index.js`](./src/index.js) 的全部代码粘贴覆盖进去，再次 Deploy。
4. 建议在 Worker 的 Settings > Domains & Routes > Custom Domain 里绑定自己的域名，默认 `*.workers.dev` 在国内通常无法直连。
5. 访问 `https://<WORKER_HOST>/`，返回 `Pixiv Proxy is running.` 即部署成功。

### 方式二：使用 `cf` CLI 部署

项目使用 Cloudflare [`cf` CLI](https://developers.cloudflare.com/cf/) 和 [`cloudflare.config.ts`](./cloudflare.config.ts)。

1. 如需绑定自定义域名，复制 [`.env.example`](./.env.example) 为 `.env`（已忽略，不会提交），写入你的域名：
   ```bash
   PIXIV_PROXY_DOMAIN=pixiv.example.com
   ```
   不配置时会默认部署到 `*.workers.dev`。
2. 登录并部署：

```bash
cf auth login
pnpm run deploy
# 多账号场景可指定 profile：
# cf deploy --profile <profile>
```

## 项目结构

```text
.
├── src/index.js          # Worker 路由、代理、缓存与安全校验
├── test/index.spec.js    # Workers 运行时单元测试
├── cloudflare.config.ts  # Workers 部署、域名与日志采样配置
├── wrangler.config.ts    # Source Maps 构建配置
└── vitest.config.js      # Vitest 测试配置
```
