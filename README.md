# 东方财富公司公告 MCP

2 个只读工具支持 A 股公告分类查询、批量代码筛选、分页和正文读取。 基于 Cloudflare Workers，使用 Streamable HTTP 和 GitHub OAuth。非官方个人研究项目。

## 使用

已有部署的用户只需在支持远程 MCP 和 OAuth 的客户端添加 `https://<你的服务域名>/mcp`，打开浏览器检查回调地址并用已获准的 GitHub 账户登录。无需提供行情服务密钥，也不要把 GitHub Client Secret 填入客户端。

先用 search_notices 查询股票代码 600519，再把返回的 art_code 和股票代码交给 get_notice_content。关键词只匹配当前页标题。

- [客户端接入和排错](docs/guide/connect.md)
- [全部工具和参数](docs/guide/tools.md)

## 自行部署

1. 准备 Node.js 24 和 Cloudflare 账户。执行 `npm ci`、`npx wrangler login`。为 Worker 选择唯一名称，确认 workers.dev 子域或自定义域名。
2. 运行 `npx wrangler kv namespace create eastmoney-notice-oauth`，记下返回的 KV ID。
3. 在 [GitHub OAuth Apps](https://github.com/settings/developers) 注册独立应用：首页填 `ORIGIN`，回调填 `ORIGIN` 后接 `/callback`；记下 Client ID 与 Client Secret。
4. 复制 `wrangler.jsonc` 为 `wrangler.local.jsonc`，填写 vars 与 KV 绑定（`kv_namespaces[0].id`，binding 保持 `OAUTH_KV`）：

| 字段 | 填写内容 |
| --- | --- |
| `kv_namespaces[0].id` | 第 2 步创建的专用 KV ID |
| `ORIGIN` | Worker 源地址，仅 HTTPS、无末尾斜杠 |
| `GITHUB_CLIENT_ID` | 第 3 步创建的 GitHub OAuth App Client ID |
| `ALLOWED_GITHUB_USER_ID` | 允许登录的 GitHub 数字 ID 字符串，可用 `gh api user --jq .id` 查询 |
| `EASTMONEY_ANN_URL` | 公告列表接口地址，须为 HTTPS、不含查询参数和锚点；模板已填默认值 |
| `EASTMONEY_CONTENT_URL` | 公告正文接口地址，须为 HTTPS、不含查询参数和锚点；模板已填默认值 |
| `EASTMONEY_DETAIL_URL` | 公告详情页地址前缀（用于生成 `detail_url` 和 Referer），须为 HTTPS、不含查询参数和锚点；模板已填默认值 |
| `EASTMONEY_ATTACHMENT_HOSTS` | 允许返回的附件主机白名单，逗号分隔；每项为精确主机名或以 `.` 开头的后缀匹配；模板默认 `pdf.dfcfw.com,.eastmoney.com` |
| `EASTMONEY_USER_AGENT` | 发往上游的 User-Agent，1–200 字符且不能含换行；模板已填默认值 |

5. 运行以下命令。首次部署到写入密钥前、或部署变量缺失/格式非法时服务会返回 503。按提示输入 GitHub OAuth 应用的 Client Secret，不要把值放进命令、代码或配置文件。

```sh
npx wrangler deploy --config wrangler.local.jsonc --keep-vars
npx wrangler secret put GITHUB_CLIENT_SECRET --config wrangler.local.jsonc
```

6. 访问 `/.well-known/oauth-authorization-server` 检查服务发现。匿名访问 `/mcp` 应返回 401。若更换域名，同步更新 ORIGIN 和 GitHub 回调。不要混用两个项目的 KV 或密钥。

## 开发与验证

```sh
npm run check
npm test
npm run integration
```

集成测试在本地构建后通过 Miniflare 模拟 GitHub 身份并验证 OAuth、PKCE 与 MCP。测试不需要生产凭据。开发时可为 `http://127.0.0.1:8787/callback` 注册专用测试应用，使用本地配置和未跟踪的 `.dev.vars`，运行 `npm run dev`。

## 安全和数据限制

只授权本人发起的连接。OAuth 客户端自报名称不构成身份认证。GitHub 登录只用于核对账号 ID。服务要求精确注册的回调、PKCE S256 和 `notices:read` 权限。上游请求发往部署配置的东财域名，查询条件会传给数据源。服务在实例内短期缓存公开响应，不保证跨实例命中。

第三方数据接口可能变动、限流或返回空数据。请遵守数据提供方的使用条件，独立核对投资信息。MIT 许可仅适用于本项目代码，不授予数据使用或转售许可。详见 [LICENSE](LICENSE)。
