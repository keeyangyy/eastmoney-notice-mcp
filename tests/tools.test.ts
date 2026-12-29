import test from "node:test";
import assert from "node:assert/strict";
import { clearNoticeCacheForTests, configureEastmoney, getNoticeContent, searchNotices } from "../src/em/client.ts";
import { callTool, tools } from "../src/tools.ts";

const TEST_CONFIG = {
  EASTMONEY_ANN_URL: "https://np-anotice-stock.eastmoney.com/api/security/ann",
  EASTMONEY_CONTENT_URL: "https://np-cnotice-stock.eastmoney.com/api/content/ann",
  EASTMONEY_DETAIL_URL: "https://data.eastmoney.com/notices/detail",
  EASTMONEY_ATTACHMENT_HOSTS: "pdf.dfcfw.com,.eastmoney.com",
  EASTMONEY_USER_AGENT: "eastmoney-notice-mcp/1.0 (test)",
};
configureEastmoney(TEST_CONFIG);

const row = {
  art_code: "AN202612111832628858",
  title: "贵州茅台:贵州茅台2026年中期权益分派实施公告",
  display_time: "2026-12-11 17:05:02:232",
  notice_date: "2026-12-12 00:00:00",
  eiTime: "2026-12-11 17:07:11:000",
  codes: [{ stock_code: "600519", short_name: "贵州茅台", ann_type: "A,SHA", market_code: "1" }],
  columns: [{ column_code: "001002001", column_name: "分配预案" }],
};
function response(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
}

test("registers two stable MCP tool definitions", () => {
  assert.deepEqual(tools.map((tool) => tool.name), ["search_notices", "get_notice_content"]);
  assert.equal((tools[0].inputSchema as { additionalProperties?: boolean }).additionalProperties, false);
});

test("search maps filters, normalizes rows and reports title keyword scope", async () => {
  clearNoticeCacheForTests();
  let seen: URL | undefined;
  const result = await searchNotices({
    stock_codes: ["600519", "000001"], start_date: "2025-01-01", end_date: "2025-04-30",
    category: "financial", subcategory: 1, keyword: "权益", page: 2, page_size: 20,
  }, async (input) => {
    seen = new URL(input.toString());
    return response({ data: { total_hits: 3, list: [row, { ...row, art_code: "AN202612111832628859", title: "2024 年报" }] } });
  });
  assert.equal(seen?.searchParams.get("stock_list"), "600519,000001");
  assert.equal(seen?.searchParams.get("begin_time"), "2025-01-01");
  assert.equal(seen?.searchParams.get("end_time"), "2025-04-30");
  assert.equal(seen?.searchParams.get("f_node"), "1");
  assert.equal(seen?.searchParams.get("s_node"), "1");
  assert.equal(result.items.length, 1);
  assert.equal(result.total_hits, 3);
  assert.equal(result.keyword_scope, "当前页标题");
  assert.equal(result.items[0]?.codes[0]?.short_name, "贵州茅台");
});

test("does not allow unbounded market-wide query or malformed stock/date/category", async () => {
  await assert.rejects(searchNotices({}), /至少提供/);
  await assert.rejects(searchNotices({ stock_codes: ["60051x"] }), /6 位数字/);
  await assert.rejects(searchNotices({ stock_codes: ["600519"], start_date: "2025-02-30" }), /有效日期/);
  await assert.rejects(searchNotices({ stock_codes: ["600519"], start_date: "2025-04-01", end_date: "2025-03-01" }), /不能晚于/);
  await assert.rejects(searchNotices({ stock_codes: ["600519"], category: "all", subcategory: 1 }), /细分类/);
});

test("retries transient failures once and returns safe upstream error on repeated failure", async () => {
  clearNoticeCacheForTests();
  let calls = 0;
  const result = await searchNotices({ stock_codes: ["600519"] }, async () => {
    calls += 1;
    if (calls === 1) return new Response("busy", { status: 520 });
    return response({ data: { total_hits: 0, list: [] } });
  });
  assert.equal(calls, 2);
  assert.equal(result.items.length, 0);

  clearNoticeCacheForTests();
  await assert.rejects(searchNotices({ stock_codes: ["000001"] }, async () => new Response("busy", { status: 520 })), /HTTP 520/);
});

test("uses short isolate cache for repeated identical read", async () => {
  clearNoticeCacheForTests();
  let calls = 0;
  const fetcher = async () => {
    calls += 1;
    return response({ data: { total_hits: 0, list: [] } });
  };
  await searchNotices({ stock_codes: ["300750"], page: 2 }, fetcher);
  await searchNotices({ stock_codes: ["300750"], page: 2 }, fetcher);
  assert.equal(calls, 1);
});

test("reads ordinary JSON content and restricts attachment hosts", async () => {
  clearNoticeCacheForTests();
  let referer = "";
  const content = "年报正文第一段\n第二段";
  const result = await getNoticeContent({ art_code: row.art_code, stock_code: "600519", page: 2 }, async (input, init) => {
    const u = new URL(input.toString());
    assert.equal(u.searchParams.get("client_source"), "web");
    referer = new Headers(init?.headers).get("Referer") ?? "";
    return response({ data: {
      art_code: row.art_code, notice_title: row.title, notice_content: "\n" + content + "  ", page_size: 56,
      notice_date: row.notice_date, eiTime: row.eiTime, is_ai_summary: "0",
      attach_list: [
        { attach_name: "原文", attach_url: "https://pdf.dfcfw.com/pdf/H2_AN2026.pdf", attach_type: "0", attach_size: 1024 },
        { attach_name: "恶意链接", attach_url: "https://evil.invalid/a.pdf" },
      ],
      security: [{ stock_code: "600519", short_name: "贵州茅台" }],
    } });
  });
  assert.match(referer, /\/600519\/AN202612111832628858\.html$/);
  assert.equal(result.notice_text, content);
  assert.equal(result.truncated, false);
  assert.equal(result.page, 2);
  assert.equal(result.page_size, 56);
  assert.equal(result.attachments.length, 2);
  assert.ok(result.attachments[0]?.url);
  assert.equal(result.attachments[1]?.url, undefined);
});

test("accepts JSONP fallback and rejects wrong article or empty body", async () => {
  clearNoticeCacheForTests();
  const payload = { data: { art_code: row.art_code, notice_title: row.title, notice_content: "正文", page_size: 1 } };
  const result = await getNoticeContent({ art_code: row.art_code }, async () => new Response(`jQuery_123(${JSON.stringify(payload)});`));
  assert.equal(result.notice_text, "正文");
  clearNoticeCacheForTests();
  await assert.rejects(getNoticeContent({ art_code: row.art_code }, async () => response({ data: { art_code: "AN202612111832628859", notice_title: row.title, notice_content: "正文" } })), /编号与请求不一致/);
  clearNoticeCacheForTests();
  await assert.rejects(getNoticeContent({ art_code: row.art_code }, async () => response({ data: { art_code: row.art_code, notice_title: row.title, notice_content: "" } })), /没有可读正文/);
});

test("truncated reflects the trimmed body length", async () => {
  for (const length of [20000, 20001]) {
    clearNoticeCacheForTests();
    const result = await getNoticeContent({ art_code: row.art_code }, async () => response({
      data: { art_code: row.art_code, notice_title: row.title, notice_content: "文".repeat(length) },
    }));
    assert.equal(result.truncated, length > 20000);
    assert.equal(result.notice_text.length, 20000);
  }
});

test("dispatch validates tool names and content identifiers", async () => {
  await assert.rejects(callTool("x", {}), /未知东财工具/);
  await assert.rejects(getNoticeContent({ art_code: "bad" }), /格式无效/);
});

test("upstream URLs, user agent and attachment hosts come from configuration", async () => {
  configureEastmoney({
    EASTMONEY_ANN_URL: "https://ann.example/api/security/ann",
    EASTMONEY_CONTENT_URL: "https://content.example/api/content/ann",
    EASTMONEY_DETAIL_URL: "https://detail.example/notices/detail",
    EASTMONEY_ATTACHMENT_HOSTS: "files.example,.cdn.example",
    EASTMONEY_USER_AGENT: "eastmoney-test/2.0",
  });
  try {
    clearNoticeCacheForTests();
    let seenUrl = "";
    let seenUa = "";
    await searchNotices({ stock_codes: ["600519"] }, async (input, init) => {
      seenUrl = String(input);
      seenUa = new Headers(init?.headers).get("User-Agent") ?? "";
      return response({ data: { total_hits: 0, list: [] } });
    });
    assert.match(seenUrl, /^https:\/\/ann\.example\/api\/security\/ann\?/);
    assert.equal(seenUa, "eastmoney-test/2.0");

    clearNoticeCacheForTests();
    let contentUrl = "";
    let referer = "";
    const result = await getNoticeContent({ art_code: row.art_code, stock_code: "600519" }, async (input, init) => {
      contentUrl = String(input);
      referer = new Headers(init?.headers).get("Referer") ?? "";
      return response({ data: {
        art_code: row.art_code, notice_title: row.title, notice_content: "正文", page_size: 1,
        attach_list: [
          { attach_name: "a", attach_url: "https://files.example/a.pdf" },
          { attach_name: "b", attach_url: "https://a.cdn.example/b.pdf" },
          { attach_name: "c", attach_url: "https://evil.invalid/c.pdf" },
        ],
        security: [{ stock_code: "600519", short_name: "贵州茅台" }],
      } });
    });
    assert.match(contentUrl, /^https:\/\/content\.example\/api\/content\/ann\?/);
    assert.equal(referer, `https://detail.example/notices/detail/600519/${row.art_code}.html`);
    assert.equal(result.detail_url, `https://detail.example/notices/detail/600519/${row.art_code}.html`);
    assert.ok(result.attachments[0]?.url);
    assert.ok(result.attachments[1]?.url);
    assert.equal(result.attachments[2]?.url, undefined);
  } finally {
    configureEastmoney(TEST_CONFIG);
    clearNoticeCacheForTests();
  }
});

test("invalid upstream configuration is rejected", () => {
  assert.throws(() => configureEastmoney({ ...TEST_CONFIG, EASTMONEY_ANN_URL: "http://ann.example/api" }));
  assert.throws(() => configureEastmoney({ ...TEST_CONFIG, EASTMONEY_CONTENT_URL: "https://content.example/api?x=1" }));
  assert.throws(() => configureEastmoney({ ...TEST_CONFIG, EASTMONEY_DETAIL_URL: "not-a-url" }));
  assert.throws(() => configureEastmoney({ ...TEST_CONFIG, EASTMONEY_ATTACHMENT_HOSTS: "" }));
  assert.throws(() => configureEastmoney({ ...TEST_CONFIG, EASTMONEY_USER_AGENT: "bad\r\nheader" }));
});
