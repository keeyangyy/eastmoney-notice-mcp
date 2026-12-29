export type EastmoneyConfigSource = {
  EASTMONEY_ANN_URL: string;
  EASTMONEY_CONTENT_URL: string;
  EASTMONEY_DETAIL_URL: string;
  EASTMONEY_ATTACHMENT_HOSTS: string;
  EASTMONEY_USER_AGENT: string;
};

export type EastmoneyConfig = {
  annUrl: string;
  contentUrl: string;
  detailUrl: string;
  attachmentHosts: string[];
  userAgent: string;
};

let activeConfig: EastmoneyConfig | null = null;

export type Category = "all" | "major" | "financial" | "financing" | "risk" | "change" | "reorganization" | "holding";
export type NoticeCode = { stock_code?: string; short_name?: string; ann_type?: string; market_code?: string };
export type NoticeColumn = { column_code?: string; column_name?: string };
export type NoticeRow = {
  art_code: string;
  title: string;
  display_time?: string;
  notice_date?: string;
  eiTime?: string;
  codes: NoticeCode[];
  columns: NoticeColumn[];
};
export type NoticeSearch = {
  items: NoticeRow[];
  total_hits: number;
  page: number;
  page_size: number;
  pages: number;
  filters: { stock_codes?: string[]; start_date?: string; end_date?: string; category: Category; subcategory?: number; keyword?: string };
  keyword_scope: "当前页标题" | null;
};
export type NoticeContent = {
  art_code: string;
  title: string;
  stock_code?: string;
  short_name?: string;
  notice_date?: string;
  ei_time?: string;
  page: number;
  page_size: number;
  notice_text: string;
  content_chars: number;
  truncated: boolean;
  attachments: Array<{ title?: string; url?: string; type?: string; size?: number }>;
  detail_url?: string;
  ai_summary_available: boolean;
};

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
const cache = new Map<string, { expires: number; body: unknown }>();
const MAX_CACHE = 250;
const CACHE_TTL_MS = 45_000;

export class EastmoneyUpstreamError extends Error {
  constructor(message: string) { super(message); this.name = "EastmoneyUpstreamError"; }
}

function configured(): EastmoneyConfig {
  if (!activeConfig) throw new EastmoneyUpstreamError("东财上游尚未配置");
  return activeConfig;
}

function configUrl(value: unknown): string {
  if (typeof value !== "string" || !value || value.length > 512)
    throw new EastmoneyUpstreamError("东财上游配置无效");
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new EastmoneyUpstreamError("东财上游配置无效");
  }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash)
    throw new EastmoneyUpstreamError("东财上游配置无效");
  return url.toString();
}

function configUserAgent(value: unknown): string {
  if (typeof value !== "string" || !value || value.length > 200 || /[\r\n]/.test(value))
    throw new EastmoneyUpstreamError("东财上游配置无效");
  return value;
}

function configAttachmentHosts(value: unknown): string[] {
  if (typeof value !== "string" || !value) throw new EastmoneyUpstreamError("东财上游配置无效");
  const hosts = value.split(",").map(item => item.trim());
  if (!hosts.length || hosts.length > 50 || hosts.some(host =>
    !/^\.?[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/.test(host)))
    throw new EastmoneyUpstreamError("东财上游配置无效");
  return hosts;
}

export function parseEastmoneyConfig(source: EastmoneyConfigSource): EastmoneyConfig {
  return {
    annUrl: configUrl(source.EASTMONEY_ANN_URL),
    contentUrl: configUrl(source.EASTMONEY_CONTENT_URL),
    detailUrl: configUrl(source.EASTMONEY_DETAIL_URL),
    attachmentHosts: configAttachmentHosts(source.EASTMONEY_ATTACHMENT_HOSTS),
    userAgent: configUserAgent(source.EASTMONEY_USER_AGENT),
  };
}

export function configureEastmoney(source: EastmoneyConfigSource): void {
  activeConfig = parseEastmoneyConfig(source);
}

function attachmentHostAllowed(hostname: string, patterns: string[]): boolean {
  return patterns.some(pattern => pattern.startsWith(".") ? hostname.endsWith(pattern) : hostname === pattern);
}

function detailRefererHome(detailUrl: string): string {
  const url = new URL(detailUrl);
  url.pathname = url.pathname.replace(/[^/]*$/, "");
  return url.toString();
}

function cleanText(value: unknown, max = 500): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, max) : undefined;
}
function requiredText(value: unknown, field: string): string {
  const result = cleanText(value, 1024);
  if (!result) throw new EastmoneyUpstreamError(`东财返回数据缺少${field}`);
  return result;
}
function maybeNumber(value: unknown): number | undefined {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isSafeInteger(n) && n >= 0 ? n : undefined;
}
function validDate(value: unknown, field: string): string | undefined {
  if (value === undefined || value === "") return undefined;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error(`${field} 格式应为 YYYY-MM-DD`);
  const d = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) throw new Error(`${field} 不是有效日期`);
  return value;
}
function unwrapJsonp(text: string): unknown {
  const source = text.trim().replace(/^\uFEFF/, "");
  try { return JSON.parse(source); } catch { /* Eastmoney sometimes wraps JSON in JSONP. */ }
  const match = source.match(/^[\w$.]+\s*\(([\s\S]*)\)\s*;?$/);
  if (!match) throw new EastmoneyUpstreamError("东财返回内容无法解析");
  try { return JSON.parse(match[1]); } catch { throw new EastmoneyUpstreamError("东财返回内容不是有效 JSON"); }
}
async function requestJson(url: URL, referer?: string, fetcher: FetchLike = fetch): Promise<unknown> {
  const key = url.toString();
  const now = Date.now();
  const saved = cache.get(key);
  if (saved && saved.expires > now) return saved.body;
  if (saved) cache.delete(key);

  let lastError: Error | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9_000);
    try {
      const response = await fetcher(url, {
        method: "GET",
        headers: {
          Accept: "application/json, text/javascript, */*;q=0.01",
          "User-Agent": configured().userAgent,
          ...(referer ? { Referer: referer } : {}),
        },
        redirect: "manual",
        signal: controller.signal,
      });
      const text = await response.text();
      if (!response.ok) {
        if (attempt === 0 && [429, 500, 502, 503, 504, 520].includes(response.status)) {
          lastError = new Error(`HTTP ${response.status}`);
          continue;
        }
        throw new EastmoneyUpstreamError(`东财接口暂不可用（HTTP ${response.status}）`);
      }
      const body = unwrapJsonp(text);
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new EastmoneyUpstreamError("东财返回格式异常");
      if ("code" in body && typeof (body as { code?: unknown }).code === "number" && (body as { code: number }).code >= 400) {
        throw new EastmoneyUpstreamError("东财查询失败");
      }
      cache.set(key, { expires: Date.now() + CACHE_TTL_MS, body });
      if (cache.size > MAX_CACHE) {
        for (const [k, v] of cache) if (v.expires <= Date.now()) cache.delete(k);
        while (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value!);
      }
      return body;
    } catch (error) {
      lastError = error instanceof Error ? error : new Error("request failed");
      if (attempt === 0 && !(error instanceof EastmoneyUpstreamError)) continue;
      if (attempt === 0 && error instanceof EastmoneyUpstreamError && /HTTP (429|500|502|503|504|520)/.test(error.message)) continue;
      break;
    } finally {
      clearTimeout(timer);
    }
  }
  if (lastError instanceof EastmoneyUpstreamError) throw lastError;
  throw new EastmoneyUpstreamError(lastError?.name === "AbortError" ? "东财请求超时，请稍后重试" : "东财网络请求失败，请稍后重试");
}

function categoryNodes(category: Category, subcategory?: number): { fNode: number; sNode: number } {
  const parent: Record<Category, number> = {
    all: 0, financial: 1, financing: 2, risk: 3, change: 4, major: 5, reorganization: 6, holding: 7,
  };
  if (subcategory !== undefined && (category === "all" || subcategory < 1 || subcategory > 99)) {
    throw new Error("细分类编号应与具体大类一起使用，范围为 1–99");
  }
  return { fNode: parent[category], sNode: subcategory ?? 0 };
}

function normalizeNotice(item: unknown): NoticeRow {
  if (!item || typeof item !== "object") throw new EastmoneyUpstreamError("东财公告条目格式异常");
  const x = item as Record<string, unknown>;
  const codes = Array.isArray(x.codes) ? x.codes.flatMap((row): NoticeCode[] => {
    if (!row || typeof row !== "object") return [];
    const c = row as Record<string, unknown>;
    return [{
      stock_code: cleanText(c.stock_code, 12),
      short_name: cleanText(c.short_name, 40),
      ann_type: cleanText(c.ann_type, 40),
      market_code: cleanText(c.market_code, 8),
    }];
  }) : [];
  const columns = Array.isArray(x.columns) ? x.columns.flatMap((row): NoticeColumn[] => {
    if (!row || typeof row !== "object") return [];
    const c = row as Record<string, unknown>;
    return [{ column_code: cleanText(c.column_code, 30), column_name: cleanText(c.column_name, 80) }];
  }) : [];
  return {
    art_code: requiredText(x.art_code, "art_code"),
    title: requiredText(x.title, "title"),
    display_time: cleanText(x.display_time, 40),
    notice_date: cleanText(x.notice_date, 30),
    eiTime: cleanText(x.eiTime, 40),
    codes,
    columns,
  };
}

export async function searchNotices(input: {
  stock_codes?: string[];
  start_date?: string;
  end_date?: string;
  category?: Category;
  subcategory?: number;
  keyword?: string;
  page?: number;
  page_size?: number;
}, fetcher: FetchLike = fetch): Promise<NoticeSearch> {
  if (input.stock_codes !== undefined && (!Array.isArray(input.stock_codes) || input.stock_codes.some((code) => typeof code !== "string"))) {
    throw new Error("stock_codes 应为股票代码数组");
  }
  const stockCodes = input.stock_codes?.map((code) => {
    if (!/^\d{6}$/.test(code)) throw new Error("股票代码应为 6 位数字");
    return code;
  });
  if (stockCodes && (stockCodes.length < 1 || stockCodes.length > 50)) throw new Error("股票代码数量应为 1–50");
  const startDate = validDate(input.start_date, "start_date");
  const endDate = validDate(input.end_date, "end_date");
  if (startDate && endDate && startDate > endDate) throw new Error("start_date 不能晚于 end_date");
  const category = input.category ?? "all";
  if (!(["all", "major", "financial", "financing", "risk", "change", "reorganization", "holding"] as string[]).includes(category)) {
    throw new Error("category 不是支持的公告大类");
  }
  if (input.subcategory !== undefined && !Number.isInteger(input.subcategory)) throw new Error("subcategory 应为整数");
  const { fNode, sNode } = categoryNodes(category, input.subcategory);
  if (input.keyword !== undefined && typeof input.keyword !== "string") throw new Error("keyword 应为字符串");
  const keyword = input.keyword?.trim();
  if (keyword !== undefined && (keyword.length < 1 || keyword.length > 80)) throw new Error("关键词长度应为 1–80 个字符");
  if (!stockCodes?.length && !startDate && !endDate && !keyword && category === "all") {
    throw new Error("请至少提供股票代码、日期范围或公告分类，避免无范围查询");
  }
  const page = input.page ?? 1;
  const pageSize = input.page_size ?? 20;
  if (!Number.isInteger(page) || page < 1 || page > 100_000) throw new Error("page 应为 1–100000");
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) throw new Error("page_size 应为 1–100");

  const url = new URL(configured().annUrl);
  const params = url.searchParams;
  params.set("sr", "-1");
  params.set("page_size", String(pageSize));
  params.set("page_index", String(page));
  params.set("ann_type", "A");
  params.set("client_source", "web");
  params.set("f_node", String(fNode));
  params.set("s_node", String(sNode));
  if (stockCodes?.length) params.set("stock_list", stockCodes.join(","));
  if (startDate) params.set("begin_time", startDate);
  if (endDate) params.set("end_time", endDate);
  const payload = await requestJson(url, undefined, fetcher) as Record<string, unknown>;
  const data = payload.data;
  if (!data || typeof data !== "object") throw new EastmoneyUpstreamError("东财公告列表响应缺少 data");
  const d = data as Record<string, unknown>;
  if (!Array.isArray(d.list)) throw new EastmoneyUpstreamError("东财公告列表响应缺少 list");
  const totalHits = maybeNumber(d.total_hits);
  if (totalHits === undefined) throw new EastmoneyUpstreamError("东财公告列表响应 total_hits 无效");
  let items = d.list.map(normalizeNotice);
  if (keyword) items = items.filter((item) => item.title.includes(keyword));
  return {
    items,
    total_hits: totalHits,
    page,
    page_size: pageSize,
    pages: Math.ceil(totalHits / pageSize),
    filters: {
      ...(stockCodes?.length ? { stock_codes: stockCodes } : {}),
      ...(startDate ? { start_date: startDate } : {}),
      ...(endDate ? { end_date: endDate } : {}),
      category,
      ...(input.subcategory !== undefined ? { subcategory: input.subcategory } : {}),
      ...(keyword ? { keyword } : {}),
    },
    keyword_scope: keyword ? "当前页标题" : null,
  };
}

function normalizeAttachment(value: unknown): NoticeContent["attachments"] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 20).flatMap((row): NoticeContent["attachments"] => {
    if (!row || typeof row !== "object") return [];
    const a = row as Record<string, unknown>;
    const candidate = cleanText(a.attach_url, 1000) ?? cleanText(a.url, 1000);
    let url: string | undefined;
    if (candidate) {
      try {
        const parsed = new URL(candidate);
        if (parsed.protocol === "https:" && !parsed.username && !parsed.password && !parsed.port &&
            attachmentHostAllowed(parsed.hostname, configured().attachmentHosts)) url = parsed.toString();
      } catch { /* Ignore malformed attachment links. */ }
    }
    return [{
      title: cleanText(a.attach_name, 200) ?? cleanText(a.title, 200),
      ...(url ? { url } : {}),
      type: cleanText(a.attach_type, 20),
      size: maybeNumber(a.attach_size),
    }];
  });
}

export async function getNoticeContent(input: {
  art_code: string;
  stock_code?: string;
  page?: number;
}, fetcher: FetchLike = fetch): Promise<NoticeContent> {
  const artCode = input.art_code.trim();
  if (!/^AN[A-Z0-9]{10,40}$/.test(artCode)) throw new Error("art_code 格式无效");
  if (input.stock_code !== undefined && typeof input.stock_code !== "string") throw new Error("stock_code 应为字符串");
  const stockCode = input.stock_code?.trim();
  if (stockCode && !/^\d{6}$/.test(stockCode)) throw new Error("stock_code 应为 6 位数字");
  const page = input.page ?? 1;
  if (!Number.isInteger(page) || page < 1 || page > 10_000) throw new Error("page 应为 1–10000");
  const config = configured();
  const url = new URL(config.contentUrl);
  url.searchParams.set("art_code", artCode);
  url.searchParams.set("client_source", "web");
  url.searchParams.set("page_index", String(page));
  const referer = stockCode ? `${config.detailUrl}/${stockCode}/${artCode}.html` : detailRefererHome(config.detailUrl);
  const payload = await requestJson(url, referer, fetcher) as Record<string, unknown>;
  const data = payload.data;
  if (!data || typeof data !== "object") throw new EastmoneyUpstreamError("东财公告正文响应缺少 data");
  const d = data as Record<string, unknown>;
  const returnedCode = requiredText(d.art_code, "正文 art_code");
  if (returnedCode !== artCode) throw new EastmoneyUpstreamError("东财返回的公告编号与请求不一致");
  const pageSize = maybeNumber(d.page_size) ?? 1;
  if (page > pageSize) throw new Error(`公告正文只有 ${pageSize} 页，page 不能超过总页数`);
  const content = cleanText(d.notice_content, 20_000) ?? "";
  if (!content) throw new EastmoneyUpstreamError("东财该页没有可读正文");
  const security = Array.isArray(d.security) ? d.security.find((x) => x && typeof x === "object") as Record<string, unknown> | undefined : undefined;
  const detailCode = stockCode || cleanText(security?.stock_code,12);
  const detailUrl = detailCode && /^\d{6}$/.test(detailCode) ? `${config.detailUrl}/${detailCode}/${artCode}.html` : undefined;
  return {
    art_code: artCode,
    title: requiredText(d.notice_title, "notice_title"),
    stock_code: cleanText(security?.stock_code, 12) ?? stockCode,
    short_name: cleanText(security?.short_name, 40),
    notice_date: cleanText(d.notice_date, 30),
    ei_time: cleanText(d.eitime, 40),
    page,
    page_size: pageSize,
    notice_text: content,
    content_chars: content.length,
    truncated: typeof d.notice_content === "string" && d.notice_content.trim().length > content.length,
    attachments: normalizeAttachment(d.attach_list),
    ...(detailUrl ? { detail_url: detailUrl } : {}),
    ai_summary_available: d.is_ai_summary === "1" || d.is_ai_summary === 1,
  };
}

/** For deterministic tests only. */
export function clearNoticeCacheForTests(): void { cache.clear(); }
