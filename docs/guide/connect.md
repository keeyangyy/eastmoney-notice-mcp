# 客户端接入

向部署者取得 MCP 地址。以下示例中的 `worker.example.org` 需要换成实际服务域名。

## ChatGPT 网页版

在设置的应用或连接器页面启用开发者模式（如账户支持），创建自定义应用。输入名称“东方财富公司公告”，服务器地址填 `https://worker.example.org/mcp`，认证选 OAuth。支持动态注册时保留客户端 ID 和密钥为空。核对客户端回调地址，点击同意并完成 GitHub 登录。完成后新建会话并选择此应用。

## Reasonix 和其他客户端

在支持 Streamable HTTP 和动态 OAuth 的客户端添加远程服务，名称可用 `eastmoney-notice`，URL 与上文相同。不设置固定 Authorization 头。在已安装 Reasonix CLI 的环境可运行 `reasonix mcp auth eastmoney-notice`，登录后在 `/mcp` 中重连。不同版本的配置入口可能有差异。

## 验证

先用 search_notices 查询股票代码 600519，再把返回的 art_code 和股票代码交给 get_notice_content。关键词只匹配当前页标题。

- 401 通常表示需要连接或重新授权。
- 403 请核对 GitHub 账号、授权页的接收地址和权限。客户端必须注册准确的 HTTPS 回调或本机回环 HTTP 地址，使用 PKCE S256 并请求 `notices:read`。
- 503 请部署者核对 ORIGIN、EASTMONEY_* 上游配置（`EASTMONEY_ANN_URL`、`EASTMONEY_CONTENT_URL`、`EASTMONEY_DETAIL_URL`、`EASTMONEY_ATTACHMENT_HOSTS`、`EASTMONEY_USER_AGENT`）、KV 和 GitHub 应用设置。
- 工具可见但查询失败时，检查参数和上游提示。不要把空响应当成无事件。
