import { getNoticeContent, searchNotices, type Category } from "./em/client.js";

export type ToolDefinition = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
};

const objectSchema = (properties: Record<string, unknown>, required: string[] = []): Record<string, unknown> => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

export const tools: ToolDefinition[] = [
  {
    name: "search_notices",
    description: "查询东方财富 A 股公告列表，可按股票代码、公告日期和大类/细类筛选，支持分页。keyword 只在当前页标题中本地匹配，不是全库搜索。返回公告编号 art_code，可用于读取正文。",
    inputSchema: objectSchema({
      stock_codes: { type: "array", items: { type: "string", pattern: "^\\d{6}$" }, minItems: 1, maxItems: 50, description: "6位股票代码，例如 600519。可批量传入" },
      start_date: { type: "string", format: "date", description: "开始日期 YYYY-MM-DD" },
      end_date: { type: "string", format: "date", description: "结束日期 YYYY-MM-DD" },
      category: { type: "string", enum: ["all", "major", "financial", "financing", "risk", "change", "reorganization", "holding"], description: "公告大类，分别是全部、重大事项、财务报告、融资公告、风险提示、信息变更、资产重组、持股变动" },
      subcategory: { type: "integer", minimum: 1, maximum: 99, description: "东方财富 s_node 细分类编号，需与 category 一起使用" },
      keyword: { type: "string", minLength: 1, maxLength: 80, description: "当前返回页内的标题包含匹配" },
      page: { type: "integer", minimum: 1, maximum: 100000, default: 1 },
      page_size: { type: "integer", minimum: 1, maximum: 100, default: 20 },
    }),
  },
  {
    name: "get_notice_content",
    description: "按东方财富公告编号读取正文指定页。分页返回原文文字和 HTTPS 附件地址。若上游无正文或访问暂时失败，会返回明确错误，调用方可改用 detail_url。",
    inputSchema: objectSchema({
      art_code: { type: "string", pattern: "^AN[A-Z0-9]{10,40}$", description: "search_notices 返回的公告编号" },
      stock_code: { type: "string", pattern: "^\\d{6}$", description: "可选股票代码，用于构造详情页链接和 Referer" },
      page: { type: "integer", minimum: 1, maximum: 10000, default: 1, description: "正文页码，从1开始。每页通常约5000字符，不能超过公告总页数" },
    }, ["art_code"]),
  },
];

export async function callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
  if (name === "search_notices") {
    const category = (args.category ?? "all") as Category;
    return searchNotices({
      stock_codes: args.stock_codes as string[] | undefined,
      start_date: args.start_date as string | undefined,
      end_date: args.end_date as string | undefined,
      category,
      subcategory: args.subcategory as number | undefined,
      keyword: args.keyword as string | undefined,
      page: args.page as number | undefined,
      page_size: args.page_size as number | undefined,
    });
  }
  if (name === "get_notice_content") {
    if (typeof args.art_code !== "string") throw new Error("art_code 为必填字符串");
    return getNoticeContent({
      art_code: args.art_code,
      stock_code: args.stock_code as string | undefined,
      page: args.page as number | undefined,
    });
  }
  throw new Error(`未知东财工具：${name}`);
}
