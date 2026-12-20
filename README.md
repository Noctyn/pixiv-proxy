# Pixiv Proxy

基于 Cloudflare Workers 构建的 Pixiv 图片与 API 反向代理网关。支持图片 CDN（含 Ugoira 动图 `.zip`）、App API、OAuth 鉴权与 Web 节点，可直接对接 [PixEz Flutter](https://github.com/Notsfsssf/pixez-flutter)、[Pixiv-Shaft](https://github.com/CeuiLiSA/Pixiv-Shaft)、[Pixiv-Viewer](https://github.com/asadahimeka/pixiv-viewer) 等第三方客户端或浏览器前端。

> 仅用于个人学习与合法用途，请遵守 Pixiv 服务条款、版权要求及相关法律法规。

---

## 核心特性

- **流式转发**：直接透传上游 `ReadableStream`，不在 Worker 内存中缓冲大文件或动图压缩包。
- **差异化缓存**：
  - 图片资源在浏览器与 Cloudflare 边缘默认缓存 30 天（`public, max-age=2592000, immutable`），支持 `206 Partial Content` 断点续传与 `304 Not Modified` 协商缓存。
  - API / OAuth 响应强制 `CDN-Cache-Control: no-store`，同时完整透传上游 `4xx`/`5xx` JSON 错误体，便于客户端识别并刷新 Token。
- **防盗链与请求头隔离**：
  - 图片请求自动注入 `Referer: https://www.pixiv.net/`，仅白名单透传 `Range`、`If-Range`、`If-None-Match`、`If-Modified-Since`、`Accept`、`Accept-Encoding`、`User-Agent`，避免泄露 `Cookie` / `Authorization`。
  - API 请求保留客户端特征头（`Authorization`、`App-OS`、`X-Client-Time`、`X-Client-Hash` 等），剥离 hop-by-hop 头及浏览器 `Origin`。
- **安全边界**：
  - 全量域名、路径前缀与方法采用 `Set` 白名单校验，阻止非法主机与原型链属性绕过。
  - 校验多层 URL 编码路径穿越、图片扩展名及上游 `Content-Type`。
  - 限制重定向仅在同类别白名单域名内进行（最多 3 次），跨主机跳转自动剥离 `Authorization` / `Cookie`。
- **CORS 与可观测性**：默认开启全跨域支持，并在配置中启用了 Cloudflare Workers Logs 与 Traces 采样。

---

## 支持的节点与路由规则

| 类别 | 目标域名 | 简写前缀（默认目标） | 允许方法 | 缓存策略 |
| --- | --- | --- | --- | --- |
| **图片 CDN** | `i.pximg.net`<br>`s.pximg.net`<br>`imp.pixiv.net`<br>`source.pixiv.net` | `img-original`、`img-master`、`c`、`custom-thumb`、`novel-img`、`img-zip-ugoira`、`user-profile`、`novel-cover`、`novel-cover-master`、`background`（默认转发至 `i.pximg.net`）<br>`common`（转发至 `s.pximg.net`） | `GET`、`HEAD`、`OPTIONS` | 边缘与浏览器缓存 30 天（`immutable`） |
| **App API** | `app-api.pixiv.net` | `v1`、`v2`、`v3`、`web`、`api`、`pixiv-app-api`（转发至 `app-api.pixiv.net`） | `GET`、`HEAD`、`POST`、`PUT`、`DELETE`、`PATCH`、`OPTIONS` | 禁止 CDN 缓存（`CDN-Cache-Control: no-store`） |
| **OAuth & Web** | `oauth.secure.pixiv.net`<br>`accounts.pixiv.net`<br>`www.pixiv.net`<br>`touch.pixiv.net` | `auth`、`pixiv-oauth`（转发至 `oauth.secure.pixiv.net`） | `GET`、`HEAD`、`POST`、`PUT`、`DELETE`、`PATCH`、`OPTIONS` | 禁止 CDN 缓存（`CDN-Cache-Control: no-store`） |

图片节点允许的文件扩展名：`.jpg`、`.jpeg`、`.png`、`.gif`、`.webp`、`.avif`、`.bmp`、`.zip`（Ugoira 动图）。

---

## URL 用法

将下方 `<WORKER_HOST>` 替换为你的 Worker 域名（例如 `pixiv.example.com`）：

### 1. 完整域名模式（推荐客户端使用）

在路径第一段显式指定上游域名：

```text
# 图片 / Ugoira 动图
https://<WORKER_HOST>/i.pximg.net/img-original/img/2026/01/01/00/00/00/12345678_p0.jpg
https://<WORKER_HOST>/i.pximg.net/img-zip-ugoira/img/2026/01/01/00/00/00/12345678_ugoira600x600.zip
https://<WORKER_HOST>/s.pximg.net/common/images/no_profile.png

# App API
https://<WORKER_HOST>/app-api.pixiv.net/v1/illust/detail?illust_id=12345678
https://<WORKER_HOST>/app-api.pixiv.net/v2/illust/ranking?mode=day

# OAuth 鉴权
https://<WORKER_HOST>/oauth.secure.pixiv.net/auth/token
```

### 2. 简写模式

省略常见域名，按路径前缀自动路由：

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

---

## 客户端集成

### PixEz Flutter

以最新版 [PixEz Flutter](https://github.com/Notsfsssf/pixez-flutter) 为例：

1. 打开 **更多** > **偏好设置** > **网络**。
2. 点击 **图片来源**，直接填入你的 Worker **纯域名**（不带 `https://` 与路径后缀）：
   ```text
   <WORKER_HOST>
   ```
   例如 `pixiv.example.com`。PixEz 会自动将 `i.pximg.net` 替换为该域名，直接命中本项目的图片简写路由（支持插画原图、缩略图、头像及 Ugoira 动图 `.zip`）。
3. **连接方式**（内容与图片 / 登录验证）与 **高级设置**（代理地址 / ECH）按实际网络环境保持默认或自行调整即可。

### Pixiv-Shaft

以 [Pixiv-Shaft](https://github.com/CeuiLiSA/Pixiv-Shaft) 为例：

1. 进入 **设置**，找到图片源 / 图片加速代理设置，切换为 **自定义反代**。
2. 填入**带协议的完整前缀**（不带尾部斜杠）：
   ```text
   https://<WORKER_HOST>
   ```
   例如 `https://pixiv.example.com`。Shaft 会将 `i.pximg.net` 与 `s.pximg.net` 统一改写到该前缀，本项目已兼容其插画、动图、小说原尺寸封面（`novel-cover-master`）以及 `s.pximg.net` 默认头像与表情（`common`）。
3. 保存后完全重启 App 使设置生效。

### Pixiv-Viewer

以 [Pixiv-Viewer](https://github.com/asadahimeka/pixiv-viewer) 为例，同时支持**自定义图床**与 **AppAPI 代理模式**：

- **自定义图床（`PXIMG_PROXY`）**：填入纯域名 `<WORKER_HOST>`（不带 `https://`）。
- **AppAPI 代理（`APP_API_PROXY`）**：填入纯域名 `<WORKER_HOST>`，本项目已内置 `/pixiv-app-api/...` 与 `/pixiv-oauth/...` 路径别名映射。

---

## 本地开发与测试

需要 Node.js 22.18+ 与 `pnpm`：

```bash
# 安装依赖
pnpm install

# 运行单元测试（基于 Workers 运行时与 fetchMock）
pnpm test -- --run

# 启动本地开发服务
pnpm run dev
```

---

## 部署到 Cloudflare Workers

### 方式一：网页控制台手动部署（无需安装本地环境）

[`src/index.js`](./src/index.js) 是**零依赖的单文件 ES Module**，无需打包即可直接粘贴运行：

1. 登录 [Cloudflare Dashboard](https://dash.cloudflare.com/)，在左侧进入 **Workers & Pages**（计算 > Workers 和 Pages）。
2. 点击 **Create**（创建）> **Create Worker**（创建 Worker），填写名称（如 `pixiv-proxy`）后点击 **Deploy**（部署）。
3. 点击 **Edit code**（编辑代码），将 [`src/index.js`](./src/index.js) 的全部内容复制粘贴并覆盖默认代码，再点击右上角 **Deploy**（部署）。
4. （可选，推荐）进入该 Worker 的 **Settings** > **Domains & Routes** > **Add** > **Custom Domain**，绑定你在 Cloudflare 托管的自定义域名（避免国内访问默认 `*.workers.dev` 受限）。
5. 访问 `https://<WORKER_HOST>/`，看到 `Pixiv Proxy is running.` 即表示部署成功。

### 方式二：使用 `cf` CLI 部署（推荐开发者）

本项目使用 Cloudflare 官方 [`cf` CLI](https://developers.cloudflare.com/cf/) 与类型化配置 [`cloudflare.config.ts`](./cloudflare.config.ts)。

1. （可选）如需绑定自定义域名，复制 [`.env.example`](./.env.example) 为 `.env`（已加入 `.gitignore`，不会提交到仓库），填入你在 Cloudflare 托管的域名：
   ```bash
   PIXIV_PROXY_DOMAIN=pixiv.example.com
   ```
   未设置时将自动部署到默认的 `*.workers.dev` 子域。
2. 登录 Cloudflare 并部署：

```bash
# 登录账号（如使用多账号 profile，可通过 cf auth activate <profile> 绑定目录）
cf auth login

# 部署至生产环境
pnpm run deploy
# 或显式指定 profile：
# cf deploy --profile <profile>
```

---

## 项目结构

```text
.
├── src/index.js          # Worker 核心路由、代理、缓存与安全校验逻辑
├── test/index.spec.js    # Workers 运行时单元测试（路由、安全、缓存、重定向、错误透传）
├── cloudflare.config.ts  # Cloudflare Workers 部署、域名与可观测性配置
├── wrangler.config.ts    # Wrangler 扩展构建配置（Source Maps）
└── vitest.config.js      # Vitest Workers 测试配置
```
