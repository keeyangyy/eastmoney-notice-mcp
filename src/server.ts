import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { tools, callTool } from './tools.ts'

export async function handleMcp(req: Request): Promise<Response> {
  if (req.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } })
  const server = new Server({ name: 'eastmoney-notice-mcp', version: '0.1.0' }, { capabilities: { tools: {} } })
  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: tools.map(tool => ({
      ...tool,
      inputSchema: { ...tool.inputSchema, type: 'object' as const },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true }
    }))
  }))
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    try {
      const definition = tools.find(tool => tool.name === params.name)
      if (!definition) throw new Error('未知工具')
      const fields = definition.inputSchema.properties as Record<string, unknown>
      if (Object.keys(params.arguments ?? {}).some(key => !Object.hasOwn(fields, key))) throw new Error('包含未定义的参数')
      const result = await callTool(params.name, params.arguments ?? {})
      const text = JSON.stringify(result)
      if (!text || text.length > 150000) throw new Error('请缩小查询范围或分页')
      return { content: [{ type: 'text' as const, text }] }
    } catch (err) {
      const msg = err instanceof Error && err.message.length <= 240 && /[\u4e00-\u9fff]/.test(err.message)
        && !/https?:|[\r\n]/.test(err.message) ? err.message : '查询失败，请检查参数或稍后再试'
      return { isError: true, content: [{ type: 'text' as const, text: msg }] }
    }
  })
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined, enableJsonResponse: true
  })
  await server.connect(transport)
  try { return await transport.handleRequest(req) }
  finally { await server.close() }
}
