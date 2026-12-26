
"""Exercise the production-built Nezha network view with intercepted API/WS."""
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlparse, parse_qs
import mimetypes
import os
import json
import re
from playwright.sync_api import sync_playwright, expect

root=Path(__file__).resolve().parents[1]
dist=root/'themes/nezha/dist'
origin='http://127.0.0.1:18997'
identifier='11111111-1111-4111-8111-111111111111'
min_ms=60_000
hour_ms=60*min_ms
base=1798192860000
config=dict(version='fixture',is_public=True,authorization=False,features={'monitor_latency':True},
            site_title='Fixture',default_language='en',preferred_theme='light',turnstile_enabled=False,
            verified=True,frontend_ws_timeout_minutes=240)
node={'id':identifier,'name':'Offline Fixture','online':True}

def run(browser, variant='regular'):
    context=browser.new_context(locale='en-US',service_workers='block',
        viewport={'width':1000,'height':850})
    page=context.new_page()
    state=dict(now=base,error_once=False,stall_once=False,sequence=0,closed_revision=0)
    requests=[]
    cursors=[]
    counts=Counter()
    errors=[]
    held=[]
    page.on('pageerror',lambda error:errors.append(str(error)))

    def route(r):
        if not r.request.url.startswith(origin+'/'):
            return r.abort()
        u=urlparse(r.request.url)
        p=u.path
        if p.startswith('/api/') or p=='/__do/health':
            counts[p]+=1
            vals={'/api/config':config,'/api/server':node,'/api/servers':dict(servers=[node],latestReportUpdates=[]),
                  '/api/history/all':[],'/__do/health':dict(ok=True,subscribers=1)}
            if p!='/api/monitor/latency':
                return r.fulfill(json=vals.get(p,[]))
            q=parse_qs(u.query)
            assert 'grain' not in q, q
            view=q['view'][0]
            assert q['hours']==['24'] and q['id']==[identifier]
            requests.append(view)
            after=int(q['after'][0]) if 'after' in q else None
            cursors.append(after)
            if variant=='first-error' or state['error_once']:
                state['error_once']=False
                return r.fulfill(status=503,json={'error':'fixture test outage'})
            if state['stall_once']:
                state['stall_once']=False
                held.append(r)
                return
            wall=state['now']
            now=min(wall,(after//hour_ms+1)*hour_ms) if after is not None else wall
            lower=now-24*hour_ms
            cut=(after//hour_ms*hour_ms if after is not None else (now-15*min_ms)//hour_ms*hour_ms) if view=='tail' else lower
            state['sequence']+=1
            points=[dict(bucket_start=at,avg_latency_ms=17+state['sequence']+i,packet_loss_pct=0)
                    for i,at in enumerate(range(now-15*min_ms,now,30_000))]
            if view=='repair':
                now=after+hour_ms
                cut=after
                lower=wall-24*hour_ms
                points=[dict(bucket_start=after,avg_latency_ms=41,packet_loss_pct=17)]
            if view=='window':
                points=[dict(bucket_start=now-5*hour_ms,avg_latency_ms=100,packet_loss_pct=0)]+points
            data=dict(id=identifier,hours=24,bucket_seconds=30,
                      series=[dict(task_id='probe',series_id=1,name='Test monitor',kind='icmp',points=points)])
            if variant!='old-worker':
                data['series'][0]['revision']=1
                data['window']=dict(mode=view,through=now,start=lower,replace_from=cut)
                if variant=='regular':
                    data['repair_supported']=True
                    if view=='repair':
                        data['window']['repair_hour']=after
                    data['direct_revisions']=[[(base//hour_ms - 5)*hour_ms,state['closed_revision'],None]]
                if after is not None and view=='tail':
                    data['window']['has_more']=now<wall
            return r.fulfill(json=data)
        file=(dist/(p.lstrip('/') or 'index.html')).resolve()
        if file.is_relative_to(dist) and file.is_file():
            return r.fulfill(path=str(file),content_type=mimetypes.guess_type(str(file))[0] or 'application/octet-stream')
        return r.fulfill(status=404,body='')

    page.route('**/*',route)
    page.route_web_socket('**/*',lambda ws:None)
    page.clock.install(time=datetime.fromtimestamp(base/1000,tz=timezone.utc))
    page.goto(origin+'/#/server/'+identifier)
    net=page.get_by_text(re.compile('^(网络|Network)$')).first
    detail=page.get_by_text(re.compile('^(详情|Detail)$')).first
    net.wait_for()
    with page.expect_response('**/api/monitor/latency?*'):
        net.click()
    assert requests==['window'],requests

    def advance(ms,want_response=False):
        state['now']+=ms
        if want_response:
            with page.expect_response('**/api/monitor/latency?*',timeout=3000):
                page.clock.fast_forward(ms)
        else:
            page.clock.fast_forward(ms)
        page.wait_for_timeout(150)

    if variant in ('first-error','old-worker'):
        for _ in range(10):
            advance(5*min_ms)
        assert requests==['window']*(3 if variant=='first-error' else 1),requests
        print(variant, requests, 'bounded retries or compatibility response',flush=True)
        assert not errors,errors
        context.close()
        return

    for removed in ('View 30-second detail','Refresh task history','Back to 5-minute overview',
                    '查看 30 秒明细','刷新监控历史','返回 5 分钟概览','average of successful probes','延迟为成功探测均值'):
        assert page.get_by_text(removed,exact=False).count()==0, removed
    chart=page.locator('.recharts-wrapper').last
    expect(chart.locator('.recharts-surface').first).to_be_visible()
    page.evaluate("window.chartBefore=document.querySelector('.recharts-wrapper')")
    for _ in range(4): advance(min_ms)
    assert requests==['window'],requests
    advance(min_ms,True)
    assert requests==['window','tail'],requests
    assert page.evaluate("window.chartBefore===document.querySelector('.recharts-wrapper')")

    state['error_once']=True
    advance(5*min_ms,True)
    assert requests[-1]=='tail'
    expect(page.get_by_text(re.compile('last available data|上次获取'))).to_be_visible()
    assert page.evaluate("window.chartBefore===document.querySelector('.recharts-wrapper')")
    before=len(requests)
    advance(5*min_ms)
    assert len(requests)==before,requests
    advance(5*min_ms,True)
    assert requests[before:]==['tail'],requests

    state['stall_once']=True
    advance(5*min_ms)
    assert held and requests[-1]=='tail',requests
    before=len(requests)
    advance(10_000)
    assert len(requests)==before
    advance(11_000)
    expect(page.get_by_text(re.compile('last available data|上次获取'))).to_be_visible()
    assert page.evaluate("window.chartBefore===document.querySelector('.recharts-wrapper')")
    page.get_by_role('button',name=re.compile('^(Retry|Try again|重试)$')).click()
    page.wait_for_timeout(150)
    assert requests[before:]==['window'],requests
    assert page.evaluate("window.chartBefore===document.querySelector('.recharts-wrapper')")

    page.evaluate("Object.defineProperty(document,'visibilityState',{configurable:true,get:()=> 'hidden'}); "
                  "Object.defineProperty(document,'hidden',{configurable:true,get:()=>true}); "
                  "document.dispatchEvent(new Event('visibilitychange',{bubbles:true}));")
    before=len(requests)
    for _ in range(20):
        advance(min_ms)
    assert len(requests)==before,requests
    with page.expect_response('**/api/monitor/latency?*',timeout=3000):
        page.evaluate("delete document.visibilityState; delete document.hidden; "
                      "document.dispatchEvent(new Event('visibilitychange',{bubbles:true}));")
    assert requests[before:]==['tail'] and cursors[-1] is not None,(requests,cursors)
    expect(chart.locator('.recharts-surface').first).to_be_visible()
    assert page.evaluate("window.chartBefore===document.querySelector('.recharts-wrapper')")

    # Release the mock handler after the timed-out fetch was aborted.
    for old in held:
        try:
            old.abort()
        except Exception:
            pass
    before=len(requests)
    detail.click()
    advance(20_000)
    net.click()
    expect(chart.locator('.recharts-surface').first).to_be_visible()
    assert len(requests)==before,requests
    detail.click()
    advance(20*min_ms)
    assert len(requests)==before,requests
    with page.expect_response('**/api/monitor/latency?*',timeout=3000):
        net.click()
    assert requests[before:]==['tail'] and cursors[-1] is not None,(requests,cursors)
    expect(chart.locator('.recharts-surface').first).to_be_visible()
    assert not errors,errors
    print('regular',requests,'without automatic window after hide/detail timeout',flush=True)
    context.close()

with sync_playwright() as pw:
    chromium=pw.chromium.launch(executable_path=os.environ.get('CHROMIUM_BIN') or None,
        headless=True,args=['--no-sandbox','--disable-dev-shm-usage','--disable-gpu'])
    for scenario in os.environ.get('LATENCY_BROWSER_CASES','regular,old-worker,first-error').split(','):
        run(chromium,scenario)
    chromium.close()
