import assert from 'node:assert/strict';
import test from 'node:test';
import {Miniflare} from 'miniflare';
import worker from '../src/index.js';
import {initDatabase} from '../src/database/schema.js';
import {generateToken} from '../src/middleware/auth.js';
import {clearSiteSettingsCache} from '../src/utils/settings.js';
import {SERVICE_LINKS_PACKAGE} from '../src/plugins/serviceLinks/package.js';


const url='https://quota.fixture.example.com/usage?token=synthetic-private-token-only';
const proxy='socks5://tester:proxy-private-password@relay.fixture.example.com:1080';

test('SOCKS5 uses validated destination and proxy addresses without a direct fallback',async()=>{
 const {loadUsage,parseSocks5}=await import('../src/plugins/serviceLinks/subscriptions.js');
 for(const bad of ['socks5://localhost','socks5://127.0.0.1:1080','socks5://10.0.0.1','http://proxy.example.com','socks5://proxy.example.com/path','socks5://%00:secret@proxy.example.com'])
  assert.equal(parseSocks5(bad),null);
 assert.equal(parseSocks5('socks5://93.184.215.14').port,1080);
 let requests=0,privateProxy=false;
 const dns=async(input)=>{
  const u=new URL(input);
  assert.equal(u.hostname,'cloudflare-dns.com','must never directly fetch subscription in SOCKS5 mode');
  const relay=u.searchParams.get('name')==='relay.fixture.example.com';
  return Response.json({Status:0,Answer:u.searchParams.get('type')==='A'?[{type:1,data:relay?(privateProxy?'10.0.0.1':'93.184.215.15'):'93.184.215.14'}]:[]});
 };
 let expectedUA='Clash Verge';
 const read=async({url:target,targetIp,proxy:route,userAgent})=>{
  requests++;
  assert.equal(target.href,url);
  assert.equal(userAgent,expectedUA);
  assert.equal(targetIp,'93.184.215.14');
  assert.deepEqual(route,{protocol:'socks5',hostname:'93.184.215.15',port:1080,username:'tester',password:'proxy-private-password'});
  return 'UPLOAD=1; download=2; total=99';
 };
 assert.equal((await loadUsage(new URL(url),dns,parseSocks5(proxy),read)).used,3);
 expectedUA='Fixture Custom/2.0';
 assert.equal((await loadUsage(new URL(url),dns,parseSocks5(proxy),read,expectedUA)).used,3);
 await assert.rejects(loadUsage(new URL(url),dns,parseSocks5(proxy),async()=>{throw Error('proxy down')}));
 privateProxy=true;
 await assert.rejects(loadUsage(new URL(url),dns,parseSocks5(proxy),read));
 assert.equal(requests,2);
});

test('admin saves an original URL and optional SOCKS5 without Worker settings',async t=>{
 const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response()}}',d1Databases:['DB']});
 t.after(()=>mf.dispose());
 const DB=await mf.getD1Database('DB');
 const env={DB,API_SECRET:'test-only'};
 const cfg={is_public:'true',turnstile_enabled:'false',jwt_secret:'u'.repeat(32)};
 await initDatabase(DB);
 await DB.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('site_options',?)").bind(JSON.stringify(cfg)).run();
 clearSiteSettingsCache();
 const token=await generateToken(env,cfg);
 const admin=(action,extra={},auth=true)=>worker.fetch(new Request('https://fixture.example.com/admin/api',{method:'POST',
  headers:{'Content-Type':'application/json',...(auth?{Authorization:'Bearer '+token}:{})},
  body:JSON.stringify({action,...extra})}),env,{waitUntil(){}});
 const row=async()=>JSON.parse((await DB.prepare("SELECT value FROM settings WHERE key='plugin:service-links:policy'").first()).value);
 assert.equal((await admin('install_plugin',{manifest:JSON.stringify(SERVICE_LINKS_PACKAGE)})).status,200);
 assert.equal((await admin('set_service_links',{enabled:true})).status,200);
 await DB.prepare("UPDATE settings SET value=json_set(value,'$.subscriptions',json(?)) WHERE key='plugin:service-links:policy'")
  .bind(JSON.stringify({legacy:{autoHours:2,secret:'obsolete'}})).run();
 assert.deepEqual(await (await admin('list_link_subscriptions')).json(),{items:[]});
 assert.equal((await admin('set_link_subscription',{url},false)).status,401);
 assert.equal((await admin('set_link_subscription',{id:'legacy',url})).status,400);
 for(const userAgent of [null,{},'超出 ASCII','x'.repeat(257),'node\tclient','line1\r\nline2','DEL\x7f'])
  assert.equal((await admin('set_link_subscription',{url,userAgent})).status,400);
 assert.equal((await admin('set_link_subscription',{url,proxy:'socks5://10.0.0.1'})).status,400);
 const saved=await admin('set_link_subscription',{url,proxy,autoHours:2});
 assert.equal(saved.status,200);
 const {items:[created]}=await saved.json();
 assert.equal(created.name,'quota.fixture.example.com');
 assert.equal(created.autoHours,2);
 assert.equal(created.hasProxy,true);
 assert.equal(created.userAgent,'Clash Verge');
 const id=created.id;
 const {openSubscription}=await import('../src/plugins/serviceLinks/subscriptionSecrets.js');
 const stored=(await row()).urlSubscriptions[id];
 assert.equal(await openSubscription(env,id,stored.secret),url);
 assert.equal(await openSubscription(env,id,stored.proxySecret,'proxy'),proxy);
 await assert.rejects(openSubscription(env,id,stored.proxySecret));
 await assert.rejects(openSubscription(env,id+'0',stored.secret));
 for(const action of ['list_link_subscriptions','get_plugins','export_servers'])
  assert.doesNotMatch(await (await admin(action)).text(),/synthetic-private-token-only|proxy-private-password|relay\.fixture|obsolete|"secret"/);
 assert.equal((await admin('set_link_subscription',{id,name:'edited'})).status,200);
 assert.equal((await row()).urlSubscriptions[id].proxySecret,stored.proxySecret);
 assert.equal((await admin('set_link_subscription',{id,proxy:null})).status,200);
 assert.equal((await row()).urlSubscriptions[id].proxySecret,null);
 const originalFetch=globalThis.fetch;
 t.after(()=>{globalThis.fetch=originalFetch});
 let calls=0,success=true,expectedUA='Clash Verge',blocked;
 globalThis.fetch=(input,options)=>{
  const u=new URL(input);
  if(u.hostname==='cloudflare-dns.com'){
   assert.equal(u.searchParams.get('name'),'quota.fixture.example.com');
   return Promise.resolve(Response.json({Status:0,Answer:u.searchParams.get('type')==='A'?[{type:1,data:'93.184.215.14'}]:[]}));
  }
  if(u.hostname==='quota.fixture.example.com'){
   assert.equal(input,url);
   assert.equal(options.method,'GET');
   assert.equal(options.redirect,'manual');
   assert.equal(options.headers['User-Agent'],expectedUA);
   calls++;
   if(blocked)return blocked;
   return Promise.resolve(success?new Response(null,{headers:{'subscription-userinfo':'upload=3;download=7;total=100'}}):
    new Response(null,{status:302,headers:{Location:'https://elsewhere.example.com/'}}));
  }
  assert.notEqual(u.hostname,'elsewhere.example.com');
  return originalFetch(input,options);
 };
 const refresh=()=>admin('refresh_link_subscription',{id});
 assert.equal((await refresh()).status,200);
 assert.equal((await row()).urlSubscriptions[id].stats.used,10);
 assert.equal((await refresh()).status,429);
 assert.equal((await admin('refresh_link_subscription',{id,userAgent:'Per-request override rejected'})).status,400);
 expectedUA='Per subscription browser/2.0';
 assert.equal((await admin('set_link_subscription',{id,userAgent:'  '+expectedUA+'  '})).status,200);
 assert.equal((await admin('set_link_subscription',{id,name:'UA survives omitted field'})).status,200);
 const listed=(await (await admin('list_link_subscriptions')).json()).items[0];
 assert.equal(listed.userAgent,expectedUA);
 assert.doesNotMatch(await (await admin('get_plugins')).text(),/Per subscription browser/);

 await DB.prepare("UPDATE settings SET value=json_set(value,?,0) WHERE key='plugin:service-links:policy'").bind('$.urlSubscriptions.'+id+'.attempt').run();
 success=false;
 const failed=await refresh();
 assert.equal(failed.status,502);
 const failure=await failed.json();
 assert.equal(failure.code,'subscription_redirect');
 assert.doesNotMatch(JSON.stringify(failure),/synthetic-private-token-only|elsewhere|quota\.fixture/);
 const {items:[failedRow]}=await (await admin('list_link_subscriptions')).json();
 assert.equal(failedRow.failureCode,'subscription_redirect');
 assert.equal(failedRow.stats.used,10);
 assert.equal((await row()).urlSubscriptions[id].stats.used,10);
 const attempted=(await row()).urlSubscriptions[id].attempt;
 const {refreshDueLinkSubscriptions}=await import('../src/plugins/serviceLinks/subscriptions.js');
 await refreshDueLinkSubscriptions(env,attempted+2*3600000-1);
 assert.equal(calls,2);
 success=true;
 await Promise.all([refreshDueLinkSubscriptions(env,attempted+2*3600000),refreshDueLinkSubscriptions(env,attempted+2*3600000)]);
 assert.equal(calls,3);
 assert.equal((await row()).urlSubscriptions[id].failed,false);
 assert.equal((await row()).urlSubscriptions[id].failureCode,undefined);
 // A save while the provider is responding clears the held operation,
 // preventing an old UA's result from overwriting the current configuration.
 const resetAttempt=()=>DB.prepare("UPDATE settings SET value=json_set(value,?,0) WHERE key='plugin:service-links:policy'")
  .bind('$.urlSubscriptions.'+id+'.attempt').run();
 await resetAttempt();
 let release;
 blocked=new Promise(resolve=>{release=resolve});
 const pending=refresh();
 try{
  for(let i=0;i<100&&calls===3;i++)await new Promise(r=>setTimeout(r,10));
  assert.equal(calls,4);
  const reset=await admin('set_link_subscription',{id,userAgent:''});
  assert.equal(reset.status,200);
  assert.equal((await reset.json()).items[0].userAgent,'Clash Verge');
 }finally{release(new Response(null,{headers:{'subscription-userinfo':'upload=444;download=555;total=1000'}}));blocked=null;}
 assert.equal((await pending).status,409);
 assert.equal((await row()).urlSubscriptions[id].stats.used,10);
 expectedUA='Clash Verge';
 await resetAttempt();
 assert.equal((await refresh()).status,200);
 assert.equal(calls,5);

 assert.equal((await admin('set_link_subscription',{id,url:url+'-new'})).status,200);
 assert.equal((await row()).urlSubscriptions[id].stats,undefined);
 assert.equal((await admin('remove_link_subscription',{id})).status,200);
 assert.equal((await row()).urlSubscriptions[id],undefined);
});

test('proxy failures are classified without reflecting server or credential text',async()=>{
 const {readProxiedHeader}=await import('../src/plugins/serviceLinks/subscriptionTransport.js');
 const {parseSocks5,loadUsage}=await import('../src/plugins/serviceLinks/subscriptions.js');
 const parsed=parseSocks5(proxy);
 const options={url:new URL(url),targetIp:'93.184.215.14',
  proxy:{protocol:'socks5',hostname:'93.184.215.15',port:1080,username:parsed.username,password:parsed.password}};
 const matches=code=>e=>e.code===code&&!e.message.includes(parsed.password)&&!e.message.includes('private');
 await assert.rejects(readProxiedHeader({...options,dial:()=>{throw Error('private relay socket detail')}}),matches('socks5_connect'));
 for(const [replies,code] of [
  [[[5,2],[1,1]],'socks5_auth'],
  [[[5,0],[5,4,0,1]],'socks5_target'],
  [[[4,0]],'socks5_protocol'],
 ]){
  let output,idx=0;
  const socket={
   opened:Promise.resolve(),
   readable:new ReadableStream({start(controller){output=controller}}),
   writable:new WritableStream({write(){output.enqueue(Uint8Array.from(replies[idx++]));}}),
   close:async()=>{}
  };
  await assert.rejects(readProxiedHeader({...options,dial:()=>socket}),matches(code));
 }
 const dns=async input=>{
  const u=new URL(input);
  assert.equal(u.hostname,'cloudflare-dns.com');
  return Response.json({Status:0,Answer:u.searchParams.get('type')==='A'?[{type:1,data:'93.184.215.14'}]:[]});
 };
 await assert.rejects(loadUsage(new URL(url),dns,parsed,async()=>null),matches('subscription_no_header'));
 await assert.rejects(loadUsage(new URL(url),dns,parsed,async()=> 'upload=private-text'),matches('subscription_bad_header'));
});

test('manual failure immediately flags the correct row and emits the admin error toast',async()=>{
 const {readFile}=await import('node:fs/promises');
 const {safeSubscriptionCode,subscriptionFailureText}=await import('../src/shared/subscription-feedback.js');
 const source=await readFile(new URL('../src/frontend/views/admin/components/ServiceLinkSubscriptions.vue',import.meta.url),'utf8');
 const script=source.split('<script setup>')[1].split('</script>')[0].replace(/^import .*\n/gm,'');
 const sent=[], item={id:'fixture',stats:{used:10},refreshedAt:123,failed:false};
 const results=[{status:200,data:{items:[item]}},{status:502,code:'socks5_auth',error:'secret raw response'},
  {status:200,data:{items:[{...item,failed:false,failureCode:undefined,refreshedAt:234}]}}];
 const run=new Function('ref','onMounted','adminApi','defineProps','defineEmits','safeSubscriptionCode','subscriptionFailureText',
  script+'\nreturn {run,items};')(value=>({value}),()=>{},async()=>results.shift(),()=>({selectedApiIndex:0}),
  ()=> (...args)=>sent.push(args),safeSubscriptionCode,subscriptionFailureText);
 await run.run('list_link_subscriptions');
 assert.equal(await run.run('refresh_link_subscription',{id:item.id}),false);
 assert.equal(run.items.value[0].failed,true);
 assert.equal(run.items.value[0].refreshedAt,123);
 assert.deepEqual(run.items.value[0].stats,{used:10});
 assert.deepEqual(sent,[['notify',{type:'error',message:'SOCKS5 认证失败，请核对代理用户名和密码。已保留上次成功结果。'}]]);
 assert.equal(await run.run('refresh_link_subscription',{id:item.id}),true);
 assert.equal(run.items.value[0].failed,false);
});
