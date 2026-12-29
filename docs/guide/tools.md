# 东方财富公告工具

本服务向东方财富公告接口发起只读查询。两个工具不需要用户提供东方财富 Key。

## search_notices

按股票代码、日期和公告分类查找公告。至少提供股票代码、日期端点、非默认公告分类或标题关键词之一。最多 50 只股票、每页最多 100 条。

| 参数 | 说明 |
|---|---|
| `stock_codes` | 可选的 6 位股票代码数组，例如 `600519`。批量上限 50 |
| `start_date`、`end_date` | 可选日期范围，格式 `YYYY-MM-DD` |
| `category` | 公告大类，见下表 |
| `subcategory` | 可选东方财富 `s_node` 编号，需与具体大类配合 |
| `keyword` | 当前页标题本地包含匹配 |
| `page` | 页码，从 1 开始，默认 1 |
| `page_size` | 每页条数，默认 20，最大 100 |

| `category` | 东方财富 `f_node` | 含义 |
|---|---:|---|
| `all` | 0 | 全部 |
| `financial` | 1 | 财务报告 |
| `financing` | 2 | 融资公告 |
| `risk` | 3 | 风险提示 |
| `change` | 4 | 信息变更 |
| `major` | 5 | 重大事项 |
| `reorganization` | 6 | 资产重组 |
| `holding` | 7 | 持股变动 |

细分类编号直接传 `s_node`，例如 `financial` + `1` 定期报告、`financial` + `5` 业绩预告、`major` + `7` 重大合同、`reorganization` + `12` 回购。分类编号由东方财富维护，调用时应以当前上游定义为准。

`keyword` 只筛选本页标题，不是全库关键词检索。它不会扩大股票或日期范围。筛选后的条目可能少于 `page_size`，`total_hits` 表示上游基础筛选条件命中数。

响应包含 `art_code`、标题、展示时间、公告日期、上游入库时间、证券代码和分类列。`display_time`、`notice_date`、`eiTime` 是不同字段，分别保留。

## get_notice_content

用 `search_notices` 返回的 `art_code` 读取指定正文页。

| 参数 | 说明 |
|---|---|
| `art_code` | 必填公告编号，例如 `AN202612111832628858` |
| `stock_code` | 可选 6 位股票代码，用于构造详情页网址和请求来源 |
| `page` | 正文页码，默认 1。上限由请求参数校验和上游实际页数共同决定。每页通常约 5000 字符 |

正文键名由 `content` 改为 `notice_text`。调用方需更新字段读取逻辑。

| 响应字段 | 含义 |
| --- | --- |
| `notice_text` | 当前页正文，去掉首尾空白后最多保留 20,000 个 UTF-16 代码单元 |
| `content_chars` | 返回的 `notice_text` 长度，按 UTF-16 代码单元计 |
| `truncated` | 去掉首尾空白后的正文长度超过 20,000 时为 `true`。仅去除空白或存在后续页时不会触发 |
| `page`、`page_size` | 当前页码和总页数 |
| `attachments`、`detail_url` | 附件列表和可选公告详情页网址 |

服务只返回附件地址，不下载 PDF。附件只保留部署配置 EASTMONEY_ATTACHMENT_HOSTS 指定的 HTTPS 链接（默认 `pdf.dfcfw.com` 与 `*.eastmoney.com`）。

## 数据边界

- 列表和正文在 Worker isolate 内缓存 45 秒。网络错误及 HTTP 429、5xx 最多重试一次。
- 正文优先请求普通 JSON，解析时也接受 JSONP 包装。
- 长公告需要按页多次调用。上游页数和分类可能变化。
- 空正文、公告编号不一致及上游错误会以工具错误返回。
