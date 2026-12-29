import test from 'node:test'
import assert from 'node:assert/strict'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { createHash } from 'node:crypto'

const origin = 'https://worker.example'
const scope = 'notices:read'
const verifier = 'v'.repeat(48)
const challenge = createHash('sha256').update(verifier).digest('base64url')
test('OAuth, PKCE and MCP end-to-end using a simulated GitHub account',async t=>{
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules:true, scriptPath:'dist/index.js', compatibilityDate:'2026-06-01',
    compatibilityFlags:['nodejs_compat'],kvNamespaces:['OAUTH_KV'],
    bindings:{ORIGIN:origin,ALLOWED_GITHUB_USER_ID:'123',GITHUB_CLIENT_ID:'fixture',GITHUB_CLIENT_SECRET:'fixture',
      EASTMONEY_ANN_URL:'https://ann.example/api/security/ann',
      EASTMONEY_CONTENT_URL:'https://content.example/api/content/ann',
      EASTMONEY_DETAIL_URL:'https://detail.example/notices/detail',
      EASTMONEY_ATTACHMENT_HOSTS:'pdf.dfcfw.com,.eastmoney.com',
      EASTMONEY_USER_AGENT:'eastmoney-notice-mcp/1.0 (test)'},
    outboundService:async req=>{
      const url=new URL(req.url)
      if(url.hostname==='github.com' && url.pathname==='/login/oauth/access_token')
        return Response.json({access_token:'fixture'})
      if(url.hostname==='api.github.com' && url.pathname==='/user')return Response.json({id:123})
      return new Response(null,{status:404})
    }
  }))
  t.after(()=>mf.dispose())
  const send=(path,init={})=>mf.dispatchFetch(origin+path,{...init,redirect:'manual'})
  const post=(path,body,headers={})=>send(path,{method:'POST',body:JSON.stringify(body),
    headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream',...headers}})
  assert.equal((await send('/mcp')).status,401)
  assert.equal((await send('/mcp',{headers:{Authorization:'Bearer invalid'}})).status,401)
  for(const uri of ['http://127.0.0.1:54431/oauth/callback','https://client.example/cb']){
    const reg=await post('/oauth/register',{client_name:'Example',redirect_uris:[uri],token_endpoint_auth_method:'none'})
    const {client_id}=await reg.json()
    assert.ok(client_id)
    const params=new URLSearchParams({client_id,redirect_uri:uri,response_type:'code',scope,
      code_challenge:challenge,code_challenge_method:'S256',resource:origin+'/mcp',state:'test'})
    const path='/authorize?'+params
    assert.equal((await send(path)).status,200)
    const consent=await send(path,{method:'POST',headers:{Origin:origin,'Content-Type':'application/x-www-form-urlencoded'},body:'choice=yes'})
    assert.equal(consent.status,303)
    const state=new URL(consent.headers.get('location')).searchParams.get('state')
    const cb=await send('/callback?code=test&state='+state,{headers:{Cookie:consent.headers.get('set-cookie').split(';')[0]}})
    assert.equal(cb.status,303)
    const code=new URL(cb.headers.get('location')).searchParams.get('code')
    const token=await send('/oauth/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},
      body:new URLSearchParams({client_id,code,code_verifier:verifier,redirect_uri:uri,grant_type:'authorization_code',resource:origin+'/mcp'}).toString()})
    assert.equal(token.status,200)
    const {access_token}=await token.json()
    assert.ok(access_token)
    const rpc=async(method,params={})=>{
      const r=await post('/mcp',{jsonrpc:'2.0',id:1,method,params},{Authorization:'Bearer '+access_token})
      assert.equal(r.status,200)
      return (await r.json()).result
    }
    assert.ok((await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'example',version:'1'}})).serverInfo)
    const {tools}=await rpc('tools/list')
    assert.equal(tools.length,2)
    assert.ok(tools.every(t=>t.annotations.readOnlyHint && t.inputSchema.type==='object'))
    assert.equal((await rpc('tools/call',{name:'missing',arguments:{}})).isError,true)
  }
})
