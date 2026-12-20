# Pixiv Proxy

部署在 Cloudflare Workers 上的 Pixiv 反代，支持图片 CDN（含 Ugoira 动图 `.zip`）、App API、OAuth 鉴权和 Web 节点，可直接接 [PixEz Flutter](https://github.com/Notsfsssf/pixez-flutter)、[Pixiv-Shaft](https://github.com/CeuiLiSA/Pixiv-Shaft)、[Pixiv-Viewer](https://github.com/asadahimeka/pixiv-viewer) 等客户端或浏览器前端。

> 仅供个人学习与合法自用，请遵守 Pixiv 服务条款及相关法律法规。

## 特性

- 上游响应通过 `ReadableStream` 直接流式转发，不在 Worker 内存里缓冲大图和动图压缩包。
- 图片在浏览器和 Cloudflare 边缘默认缓存 30 天（`public, max-age=2592000, immutable`），支持 `206` 断点续传与 `304` 协商缓存。
- API / OAuth 响应带 `CDN-Cache-Control: no-store`，上游的 `4xx` / `5xx` JSON 错误体原样透传，不影响客户端识别过期并刷新 Token。
- 图片请求自动补上 `Referer: https://www.pixiv.net/`，只放行 `Range`、`If-Range`、`If-None-Match`、`If-Modified-Since`、`Accept`、`Accept-Encoding`、`User-Agent`，避免泄露 `Cookie` 和 `Authorization`。
- API 请求保留客户端鉴权与设备头（`Authorization`、`App-OS`、`X-Client-Time`、`X-Client-Hash` 等），剥离 hop-by-hop 头和浏览器 `Origin`。
- 域名、路径前缀和 HTTP 方法全部走 `Set` 白名单校验，拦截非法主机、原型链绕过、多层 URL 编码路径穿越，以及非允许的图片后缀和 `Content-Type`。
- 重定向限制在同类别白名单域名内（最多 3 次），跨主机跳转自动清掉 `Authorization` 和 `Cookie`。
- 默认开启 CORS，配置里启用了 Workers Logs 和 Traces 采样。

## 路由规则

| 类别 | 目标域名 | 简写前缀 | 允许方法 | 缓存 |
| --- | --- | --- | --- | --- |
| 图片 CDN | `i.pximg.net`<br>`s.pximg.net`<br>`imp.pixiv.net`<br>`source.pixiv.net` | `img-original`、`img-master`、`c`、`custom-thumb`、`novel-img`、`img-zip-ugoira`、`user-profile`、`novel-cover`、`novel-cover-master`、`background`（-> `i.pximg.net`）<br>`common`（-> `s.pximg.net`） | `GET` `HEAD` `OPTIONS` | 边缘与浏览器 30 天（`immutable`） |
| App API | `app-api.pixiv.net` | `v1`、`v2`、`v3`、`web`、`api`、`pixiv-app-api`（-> `app-api.pixiv.net`） | `GET` `HEAD` `POST` `PUT` `DELETE` `PATCH` `OPTIONS` | `CDN-Cache-Control: no-store` |
| OAuth & Web | `oauth.secure.pixiv.net`<br>`accounts.pixiv.net`<br>`www.pixiv.net`<br>`touch.pixiv.net` | `auth`、`pixiv-oauth`（-> `oauth.secure.pixiv.net`） | `GET` `HEAD` `POST` `PUT` `DELETE` `PATCH` `OPTIONS` | `CDN-Cache-Control: no-store` |

图片节点只放行以下后缀：`.jpg`、`.jpeg`、`.png`、`.gif`、`.webp`、`.avif`、`.bmp`、`.zip`（Ugoira 动图）。

## URL 用法

将 `<WORKER_HOST>` 换成你的 Worker 域名（如 `pixiv.example.com`）。

### 完整域名模式（推荐客户端使用）

路径第一段直接写明上游域名：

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

### 简写模式

省略常见域名，按前缀自动路由：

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

## 客户端配置

### PixEz Flutter

1. 打开 **更多 > 偏好设置 > 网络 > 图片来源**。
2. 填入纯域名，不要带 `https://` 和路径：
   ```text
   <WORKER_HOST>
   ```
   例如 `pixiv.example.com`。PixEz 会把 `i.pximg.net` 替换成该域名，直接命中图片简写路由，原图、缩略图、头像和动图 `.zip` 都可用。
3. **连接方式**与**高级设置**（代理地址 / ECH）按实际网络环境保持默认或自行调整。

### Pixiv-Shaft

1. 打开 **设置**，找到图片源 / 图片加速代理，切到 **自定义反代**。
2. 填入带协议的前缀，末尾不加 `/`：
   ```text
   https://<WORKER_HOST>
   ```
   Shaft 会把 `i.pximg.net` 和 `s.pximg.net` 一并改写到该前缀，已兼容插画、动图、小说原尺寸封面（`novel-cover-master`）以及 `s.pximg.net` 的默认头像与表情（`common`）。
3. 保存后彻底重启 App。

### Pixiv-Viewer

自定义图床和 AppAPI 代理都支持：

- `PXIMG_PROXY`（自定义图床）：填纯域名 `<WORKER_HOST>`，不带 `https://`。
- `APP_API_PROXY`（AppAPI 代理）：同样填 `<WORKER_HOST>`，已内置 `/pixiv-app-api/...` 和 `/pixiv-oauth/...` 路径映射。

## 部署

### 网页后台直接粘贴（无需本地环境）

[`src/index.js`](./src/index.js) 是零依赖的单文件 ES Module，不用打包，可以直接粘进后台运行：

1. 登录 [Cloudflare Dashboard](https://dash.cloudflare.com/)，进入 **Workers & Pages**。
2. 点击 **Create > Create Worker**，填个名称（如 `pixiv-proxy`），先点 **Deploy**。
3. 点击 **Edit code**，把 [`src/index.js`](./src/index.js) 的全部内容粘贴覆盖默认代码，再点右上角 **Deploy**。
4. （建议）在 Worker 的 **Settings > Domains & Routes > Add > Custom Domain** 绑定一个托管在 Cloudflare 的自定义域名，国内直接访问默认的 `*.workers.dev` 往往受限。
5. 访问 `https://<WORKER_HOST>/`，看到 `Pixiv Proxy is running.` 即部署完成。

### 使用 `cf` CLI 部署

项目使用官方 [`cf` CLI](https://developers.cloudflare.com/cf/) 和 [`cloudflare.config.ts`](./cloudflare.config.ts)。

如需绑定自定义域名，先复制 [`.env.example`](./.env.example) 为 `.env`（已在 `.gitignore` 中），填上你在 Cloudflare 托管的域名：

```bash
PIXIV_PROXY_DOMAIN=pixiv.example.com
```

未设置时会自动部署到默认的 `*.workers.dev` 子域。登录并部署：

```bash
# 登录（多账号可用 cf auth activate <profile> 绑定目录）
cf auth login

# 部署到生产环境
pnpm run deploy
# 指定 profile 部署：
# cf deploy --profile <profile>
```

## 本地开发

需要 Node.js 22.18+ 与 `pnpm`：

```bash
pnpm install
pnpm test -- --run   # 基于 Workers 运行时和 fetchMock 的单元测试
pnpm run dev         # 启动本地开发服务
```

目录结构：

```text
.
├── src/index.js          # Worker 主逻辑（路由、代理、缓存、校验）
├── test/index.spec.js    # 单元测试
├── cloudflare.config.ts  # Workers 部署、域名与日志配置
├── wrangler.config.ts    # Wrangler 构建配置（Source Maps）
└── vitest.config.js      # Vitest Workers 测试配置
```
