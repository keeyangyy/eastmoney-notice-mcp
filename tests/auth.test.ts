import test from 'node:test'
import assert from 'node:assert/strict'
import {authorize,permittedRedirect} from '../src/auth.ts'
test('consent shows the recipient and checks the registered URI',async()=>{
  const origin='https://worker.example'
  const uri='http://127.0.0.1:52831/oauth/callback'
  const params=new URLSearchParams({redirect_uri:uri,client_id:'test',code_challenge:'a'.repeat(43),
    code_challenge_method:'S256',scope:'notices:read'})
  const env={ORIGIN:origin,OAUTH_PROVIDER:{
    parseAuthRequest:async()=>({scope:['notices:read'],clientId:'test'}),
    lookupClient:async()=>({clientName:'<script>',redirectUris:[uri]})
  }} as any
  const run=()=>authorize(new Request(origin+'/authorize?'+params),env)
  const res=await run()
  assert.equal(res.status,200)
  const html=await res.text()
  assert.ok(html.includes(uri) && html.includes('&lt;script&gt;'))
  params.set('redirect_uri','https://different.example/cb')
  assert.equal((await run()).status,403)
  params.append('redirect_uri',uri)
  assert.equal((await run()).status,403)
})
test('missing state rejected before any external call',async()=>{
  const origin='https://worker.example'
  assert.equal((await authorize(new Request(origin+'/callback?code=foo'),{ORIGIN:origin} as any)).status,403)
})
test('expired OAuth state rejected',async()=>{
  const origin='https://worker.example'
  const data='a'.repeat(43)+'.'+(Date.now()-601000)+'.?client_id=test'
  const state=Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(data))).toString('base64url')
  const response=await authorize(new Request(origin+'/callback?code=test&state='+state,{
    headers:{Cookie:'__Host-adapter='+data}}),{ORIGIN:origin} as any)
  assert.equal(response.status,403)
})
test('GitHub identity outside allowlist is rejected',async()=>{
  const origin='https://worker.example'
  const data='a'.repeat(43)+'.'+Date.now()+'.?client_id=test'
  const state=Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(data))).toString('base64url')
  const originalFetch=globalThis.fetch
  let completed=false
  globalThis.fetch=async(input)=>String(input).includes('access_token')
    ? Response.json({access_token:'fixture'}) : Response.json({id:2})
  try {
    const response=await authorize(new Request(origin+'/callback?code=test&state='+state,{
      headers:{Cookie:'__Host-adapter='+data}}),{
      ORIGIN:origin,GITHUB_CLIENT_ID:'fixture',GITHUB_CLIENT_SECRET:'fixture',ALLOWED_GITHUB_USER_ID:'1',
      OAUTH_PROVIDER:{parseAuthRequest:async()=>({scope:['notices:read']}),completeAuthorization:async()=>{completed=true}}
    } as any)
    assert.equal(response.status,403)
    assert.equal(completed,false)
  } finally {globalThis.fetch=originalFetch}
})
