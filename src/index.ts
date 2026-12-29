import { OAuthProvider } from '@cloudflare/workers-oauth-provider'
import { authorize,type Env } from './auth.ts'
import { configureEastmoney } from './em/client.ts'
import { handleMcp } from './server.ts'

export default {
  async fetch(req:Request,env:Env,ctx:ExecutionContext) {
    const url=new URL(req.url)
    if(url.origin!==env.ORIGIN || !env.EASTMONEY_ANN_URL || !env.EASTMONEY_CONTENT_URL ||
      !env.EASTMONEY_DETAIL_URL || !env.EASTMONEY_ATTACHMENT_HOSTS || !env.EASTMONEY_USER_AGENT ||
      !env.GITHUB_CLIENT_SECRET || !env.GITHUB_CLIENT_ID || !/^\d+$/.test(env.ALLOWED_GITHUB_USER_ID))
      return new Response('Not configured',{status:503})
    try { configureEastmoney(env) }
    catch { return new Response('Not configured',{status:503}) }
    const provider=new OAuthProvider<Env>({
      apiRoute:'/mcp', authorizeEndpoint:'/authorize', tokenEndpoint:'/oauth/token',
      clientRegistrationEndpoint:'/oauth/register',
      scopesSupported:['notices:read','offline_access'],requiredScopes:['notices:read'],
      resourceMetadata:{resource:env.ORIGIN+'/mcp',authorization_servers:[env.ORIGIN]},
      defaultHandler:{async fetch(request,bindings){
        try {return await authorize(request,bindings)}
        catch {return new Response('Authorization failed',{status:400})}
      }},
      apiHandler:{async fetch(request,bindings,context) {
        if(new URL(request.url).pathname!=='/mcp' ||
          (context.props as {userId?:string}|undefined)?.userId!==bindings.ALLOWED_GITHUB_USER_ID)
          return new Response('Forbidden',{status:403})
        return handleMcp(request)
      }}
    })
    try {
      const res=await provider.fetch(req,env,ctx)
      const headers=new Headers(res.headers)
      headers.set('Cache-Control','no-store')
      return new Response(res.body,{status:res.status,headers})
    } catch {return new Response('Service unavailable',{status:503})}
  }
}
