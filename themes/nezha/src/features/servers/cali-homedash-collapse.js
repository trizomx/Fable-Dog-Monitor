/* Cali-Lite 0.20.108, MIT: see CALI-LINKS-NOTICE.md.
 * Integration: ES module export, loading palette and fixed Fable display window.
 */
/**
 * HomeDash loading-collapse renderer (independent port).
 * Motion / compositing ported against the USER-SUPPLIED deployed bundles:
 * reference/author-chart-engine-77613.txt (source lines 53-55, 200-239,
 * 254-366, 630-679, 1400-1500, 2577-2629, 2956-2967, 3052-3056),
 * reference/author-card-and-sparkline-37992.txt (source lines 3613-3739).
 *
 * Browser ES module, no dependencies. Color is supplied externally.
 * This is an independent rewrite; original TurboPack modules remain in
 * reference/ for exact comparison. It does not promise pixel identity.
 */

const AUTHOR = Object.freeze({
  windowSecs: 30,
  futureRatio: 0.015,
  maxPoints: 60,
  padding: Object.freeze({ top: 4, right: 0, bottom: 2, left: 4 }),
  lineWidth: 1.5,
  revealInAlpha: 0.09,
  revealOutAlpha: 0.14,
  loadingBlendAlpha: 0.14,
  valueLerpBase: 0.08,
  dynamicLerpBonus: 0.2,
  timeBaseMs: 16.67,
  maxDtMs: 50,
  fadeLeftPx: 40,
  waveAmplitudeRatio: 0.07,
  referenceThreshold: 3,
  pixelRatioCap: 3
});

const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
function frameLerp(current, target, alpha, dtMs = 16.67) {
  return current + (target - current) *
    (1 - Math.pow(1 - alpha, dtMs / AUTHOR.timeBaseMs));
}
function waveY(u, center, amplitude, phase) {
  return center + amplitude * (
    0.55 * Math.sin(9.4 * u + phase) +
    0.30 * Math.sin(15.7 * u + 1.3 * phase) +
    0.15 * Math.sin(4.2 * u + 0.7 * phase)
  );
}
function breath(ms) {
  return 0.22 + 0.08 * Math.sin(ms / 1200 * Math.PI);
}
function preloadY(u, h) {
  return h * (0.15 + 0.037 * Math.sin(u * 8.4) + 0.02 * Math.cos(u * 15));
}
function revealAtX(reveal, x, left, width) {
  const p = clamp((x - left) / width);
  return clamp((reveal - 2 * Math.abs(p - 0.5) * 0.4) / 0.6);
}

// Same monotone cubic tangent construction as bundle 77613 f(ctx, points).
function monotonePath(ctx, points) {
  if (points.length < 2) return;
  if (points.length === 2) {
    ctx.lineTo(points[1][0], points[1][1]);
    return;
  }
  const len = points.length;
  const span = new Array(len - 1);
  const secant = new Array(len - 1);
  for (let i = 0; i < len - 1; i++) {
    span[i] = points[i + 1][0] - points[i][0];
    secant[i] = span[i] === 0 ? 0 :
      (points[i + 1][1] - points[i][1]) / span[i];
  }
  const tangent = new Array(len);
  tangent[0] = secant[0];
  tangent[len - 1] = secant[len - 2];
  for (let i = 1; i < len - 1; i++) {
    tangent[i] = secant[i - 1] * secant[i] <= 0
      ? 0 : (secant[i - 1] + secant[i]) / 2;
  }
  for (let i = 0; i < len - 1; i++) {
    if (secant[i] === 0) {
      tangent[i] = 0;
      tangent[i + 1] = 0;
    } else {
      const a = tangent[i] / secant[i];
      const b = tangent[i + 1] / secant[i];
      if (a * a + b * b > 9) {
        const scale = 3 / Math.sqrt(a * a + b * b);
        tangent[i] = scale * a * secant[i];
        tangent[i + 1] = scale * b * secant[i];
      }
    }
  }
  for (let i = 0; i < len - 1; i++) {
    const d = span[i];
    ctx.bezierCurveTo(
      points[i][0] + d / 3,
      points[i][1] + tangent[i] * d / 3,
      points[i + 1][0] - d / 3,
      points[i + 1][1] - tangent[i + 1] * d / 3,
      points[i + 1][0], points[i + 1][1]
    );
  }
}

function rgba(color) {
  if (color.startsWith('#')) {
    let h = color.slice(1);
    if (h.length === 3) h = [...h].map(v => v + v).join('');
    if (h.length >= 6) {
      return [parseInt(h.slice(0,2),16), parseInt(h.slice(2,4),16),
        parseInt(h.slice(4,6),16), 1];
    }
  }
  const r = color.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([.\d]+))?/);
  if (r) return [+r[1], +r[2], +r[3], r[4] === undefined ? 1 : +r[4]];
  return [128,128,128,1];
}
function mixRGBA(a, b, progress) {
  if (progress <= 0) return a;
  if (progress >= 1) return b;
  const A = rgba(a), B = rgba(b);
  const c = A.slice(0,3).map((v, i) => Math.round(v + (B[i]-v)*progress));
  const alpha = A[3] + (B[3] - A[3])*progress;
  return alpha >= 0.995 ? `rgb(${c.join(',')})` :
    `rgba(${c.join(',')},${alpha.toFixed(3)})`;
}
function rgb3(color) { return rgba(color).slice(0,3); }
function palette(color, theme) {
  const [r,g,b] = rgb3(color);
  const dark = theme === 'dark';
  return {
    line: color,
    loadingLine: dark ? '#8b95a1' : '#9aa3ad',
    lineWidth: AUTHOR.lineWidth,
    gridLabel: dark ? 'rgba(255, 255, 255, 0.4)' : 'rgba(0, 0, 0, 0.35)',
    // The deployed Canvas 2D patch replaces the engine's default
    // 0.12/0.08 and zero-bottom gradient with these EXACT opacities:
    fillTop: `rgba(${r}, ${g}, ${b}, ${dark ? 0.26 : 0.30})`,
    fillBottom: `rgba(${r}, ${g}, ${b}, ${dark ? 0.04 : 0.02})`
  };
}
function drawLoadingWave(ctx, w, h, pad, pal, ms, alpha, overrideColor) {
  const chartW = w-pad.left-pad.right, chartH=h-pad.top-pad.bottom;
  if (chartW <= 0 || chartH <= 0 || alpha <= 0.01) return;
  const points=[];
  for (let i=0; i<=32; i++) {
    const u=i/32;
    points.push([pad.left+u*chartW, preloadY(u,h)]);
  }
  ctx.save();
  ctx.beginPath(); ctx.moveTo(...points[0]); monotonePath(ctx,points);
  ctx.strokeStyle = overrideColor ?? pal.loadingLine;
  ctx.lineWidth = pal.lineWidth;
  ctx.globalAlpha = alpha*0.25;
  ctx.lineCap='round'; ctx.lineJoin='round'; ctx.stroke();
  ctx.restore();
}

// This odd center eraser is really present in the original P(..., true, '')
// during chart reveal. Do not replace it with a whole-canvas fade.
function drawEmptyTextCenterEraser(ctx,w,h,pad,ms,alpha,emptyText='') {
  if (alpha<=0.01) return;
  const chartW=w-pad.left-pad.right, chartH=h-pad.top-pad.bottom;
  const centerX=pad.left+chartW/2, centerY=pad.top+chartH/2;
  ctx.save();
  ctx.font='400 12px system-ui, -apple-system, sans-serif';
  const measured=ctx.measureText(emptyText).width / 2 + 20;
  const from=centerX-measured-30, to=centerX+measured+30;
  const grad=ctx.createLinearGradient(from,0,to,0);
  grad.addColorStop(0,'rgba(0,0,0,0)');
  grad.addColorStop(30/(to-from),'rgba(0,0,0,1)');
  grad.addColorStop(1-30/(to-from),'rgba(0,0,0,1)');
  grad.addColorStop(1,'rgba(0,0,0,0)');
  ctx.save();
  ctx.globalCompositeOperation='destination-out';
  ctx.fillStyle=grad; ctx.globalAlpha=alpha;
  const maskHeight=2*AUTHOR.waveAmplitudeRatio*chartH+AUTHOR.lineWidth+6;
  ctx.fillRect(from,centerY-maskHeight/2,to-from,maskHeight);
  ctx.restore();
  // Nothing is painted in the original as emptyText == ''
  ctx.restore();
}
function eraseLeft(ctx,w,h,left) {
  const grad=ctx.createLinearGradient(left,0,left+AUTHOR.fadeLeftPx,0);
  grad.addColorStop(0,'rgba(0, 0, 0, 1)');
  grad.addColorStop(1,'rgba(0, 0, 0, 0)');
  ctx.save();ctx.globalCompositeOperation='destination-out';
  ctx.fillStyle=grad;
  ctx.fillRect(0,0,left+AUTHOR.fadeLeftPx,h);
  ctx.restore();
}
function computeRange(series,current,referenceValue,exaggerate=false) {
  let min=Infinity,max=-Infinity;
  for (const p of series) { min=Math.min(min,p.value); max=Math.max(max,p.value); }
  min=Math.min(min,current,referenceValue);
  max=Math.max(max,current,referenceValue);
  const span=max-min;
  const least=(span*(exaggerate?.02:.1)) || (exaggerate?.04:.4);
  if (span < least) {const mid=(min+max)/2;return {min:mid-least/2,max:mid+least/2};}
  const pad=span*(exaggerate?.01:.12);
  return {min:min-pad,max:max+pad};
}
function normalizeTime(time) {
  if (typeof time==='number') return time>1e12 ? time/1000 : time;
  if (time instanceof Date) return time.getTime()/1000;
  if (typeof time==='string') {
    const m=time.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T])(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?$/);
    if (m) return new Date(+m[1],+m[2]-1,+m[3],+m[4],+m[5],+m[6]).getTime()/1000;
    return Date.parse(time)/1000;
  }
  return NaN;
}

// Fable's page may be backgrounded longer than the graph's real-time
// viewport. Keep the last measured curve on screen until new samples arrive.
function heldTrafficTime(wall, windowSecs, previous, latest) {
  const safeRight = Math.max(latest, previous + windowSecs * (1 - AUTHOR.futureRatio) - 1);
  return Math.min(Math.max(wall, latest), safeRight, latest + windowSecs * .22);
}

/** Standalone replica of only the author HomeDash top-card loading-to-line transition. */
class HomeDashCollapse {
  constructor(canvas, {
    color='#22c55e', theme='dark', loading=true,
    width, height, referenceThreshold=AUTHOR.referenceThreshold,
    autoStart=true, initialValue=0, displayWindowSecs=AUTHOR.windowSecs,
    nowSeconds=()=>Date.now()/1000
  }={}) {
    if (!(canvas instanceof HTMLCanvasElement)) throw new TypeError('Expected a canvas element');
    this.canvas=canvas;
    this.ctx=canvas.getContext('2d');
    if (!this.ctx) throw new Error('Canvas 2D context is unavailable');
    if (width!==undefined) canvas.style.width=`${width}px`;
    if (height!==undefined) canvas.style.height=`${height}px`;
    this.color=color;this.theme=theme;this.loading=loading;
    this.referenceThreshold=referenceThreshold;
    this.nowSeconds=nowSeconds;
    this.displayWindowSecs=displayWindowSecs;
    this.introClock=null;
    this.introDelay=0;
    this.displayClock=null;
    this.initialRevealDone=false;
    this.windowSecs=AUTHOR.windowSecs;
    this.viewWindowSecs=AUTHOR.windowSecs;
    this.data=[];
    this.lastValid=[];
    this.value=initialValue;this.smoothedValue=initialValue;
    this.reveal=0;this.loadingBlend=loading?1:0;
    this.rangeMin=0;this.rangeMax=1;this.rangeInitialized=false;
    this.lastFrame=0;this.raf=0;
    this.running=false;
    this.frame=this.frame.bind(this);
    if(autoStart)this.start();
  }
  setOptions({color,theme,loading,windowSecs,displayRows}={}) {
    if(displayRows!==undefined)this.displayRows=displayRows.map(r=>({time:r.time/1000,value:r.download}));
    if(Number.isFinite(windowSecs)&&windowSecs>=AUTHOR.windowSecs)this.windowSecs=windowSecs;
    if(color!==undefined){if(this.switchMorph)this.switchMorph.color=color;else this.color=color;}
    if(theme!==undefined)this.theme=theme;
    if(loading!==undefined)this.loading=!!loading;
  }
  switchData(rows,{color=this.color,theme=this.theme}={}) {
    this.introClock=null;
    this.introDelay=0;
    this.initialRevealDone=true;
    const from=this.drawnPoints?.map(p=>p.slice());
    const reduced=window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    this.switchMorph=from?.length>=2&&!reduced?{from,start:performance.now(),color,theme,oldColor:this.displayColor||this.color}:null;
    this.setData(rows);
    this.theme=theme;
    if(!this.switchMorph)this.color=color;
    this.loading=false;this.loadingBlend=0;this.reveal=1;
    this.rangeInitialized=false;this.smoothedValue=this.value;
    this.displayValue=this.displayRows?.at(-1)?.value;
  }
  setData(rows) {
    // original 37992 uses last 60 and download only, never fabricates data
    const last=rows.slice(-AUTHOR.maxPoints);
    const anchor=this.nowSeconds();
    const normalized=last.map((r,i)=>({
      time:Number.isFinite(normalizeTime(r.time))?normalizeTime(r.time):
        anchor-(last.length-i-1),
      value:Math.max(0,Number(r.download??r.value??0))
    })).filter(r=>Number.isFinite(r.time)&&Number.isFinite(r.value));
    normalized.sort((a,b)=>a.time-b.time);
    this.data=normalized;
    this.value=normalized.at(-1)?.value??0;
    if(normalized.length>=2)this.lastValid=normalized.slice();
    // Do NOT reset smoothValue on data arrival: author's useRef(value)
    // retains its first-render value throughout the loading transition.
  }
  start() {
    if(this.running)return;
    this.running=true;
    this.lastFrame=0;
    // An interrupted intro may resume much later when the card is visible.
    if(!this.initialRevealDone)this.introClock=null;
    this.raf=requestAnimationFrame(this.frame);
  }
  stop() {
    this.running=false;
    cancelAnimationFrame(this.raf);
    this.raf=0;
  }
  destroy() {this.stop();}
  restartLoading() {
    this.introClock=null;
    this.introDelay=0;
    this.displayClock=null;
    this.initialRevealDone=false;
    this.data=[];this.lastValid=[];
    this.loading=true;this.loadingBlend=1;this.reveal=0;
    this.rangeInitialized=false;this.lastFrame=0;
    this.smoothedValue=0;this.value=0;
  }
  frame(ms) {
    if(!this.running)return;
    const dt=this.lastFrame?Math.min(ms-this.lastFrame,AUTHOR.maxDtMs):AUTHOR.timeBaseMs;
    this.lastFrame=ms;
    this.render(ms,dt);
    this.raf=requestAnimationFrame(this.frame);
  }
  displayTime(wall, reveal, active) {
    // Cali positions real points at a fixed scale relative to the clock.
    // Hold that clock through the first collapse, then continue at normal
    // speed from the same frame. Data arrivals never advance the clock.
    if(!this.initialRevealDone && active) {
      this.introClock??=wall;
      if(reveal<1)return this.introClock;
      this.introDelay=clamp(wall-this.introClock,0,1.25);
      this.initialRevealDone=true;
      this.introClock=null;
    }
    this.displayClock=Math.max(this.displayClock??-Infinity,wall-this.introDelay);
    return this.displayClock;
  }
  render(ms,dt=16.67) {
    const canvas=this.canvas,ctx=this.ctx;
    // clientWidth/clientHeight are CSS layout dimensions and do not include
    // transforms (unlike getBoundingClientRect).  Author engine measures
    // layout size via ResizeObserver; this is the standalone equivalent.
    const w=canvas.clientWidth,h=canvas.clientHeight;
    if(w<=0||h<=0)return;
    const dpr=Math.min(window.devicePixelRatio||1,AUTHOR.pixelRatioCap);
    const pixW=Math.round(w*dpr),pixH=Math.round(h*dpr);
    if(canvas.width!==pixW||canvas.height!==pixH){canvas.width=pixW;canvas.height=pixH;}
    ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,w,h);
    const pad=AUTHOR.padding,chartW=w-pad.left-pad.right;
    const chartH=h-pad.top-pad.bottom;
    if(chartW<=0||chartH<=0)return;
    let pal=palette(this.color,this.theme);
    const transition=this.switchMorph;
    if(transition){
      const colorT=clamp((ms-transition.start-650)/220);
      this.displayColor=mixRGBA(transition.oldColor,transition.color,colorT);
      const oldPalette=palette(transition.oldColor,this.theme),newPalette=palette(transition.color,this.theme);
      for(const key of ['line','fillTop','fillBottom'])pal[key]=mixRGBA(oldPalette[key],newPalette[key],colorT);
      if(colorT>=1){this.color=transition.color;this.switchMorph=null;}
    }else this.displayColor=this.color;
    const renderData=this.displayRows??this.data;
    const valid=renderData.length>=2;
    const target=+(!this.loading&&valid);
    this.loadingBlend=frameLerp(this.loadingBlend,+this.loading,AUTHOR.loadingBlendAlpha,dt);
    if(this.loadingBlend<.01)this.loadingBlend=0;
    if(this.loadingBlend>.99)this.loadingBlend=1;
    this.reveal=frameLerp(this.reveal,target,target?AUTHOR.revealInAlpha:AUTHOR.revealOutAlpha,dt);
    if(Math.abs(this.reveal-target)<.005)this.reveal=target;
    const u=this.reveal, q=this.loadingBlend;
    const visibleSeries=(!this.loading&&valid)?
      (this.data.length>=2?this.data:renderData):(!this.displayRows&&u>.005?this.lastValid:[]);
    if(visibleSeries.length<2) {
      if(this.displayRows)this.drawnPoints=null;
      if(!this.initialRevealDone)this.introClock=null;
      if(q>.01)drawLoadingWave(ctx,w,h,pad,pal,ms,q);
      if(1-q>.01) {
        drawLoadingWave(ctx,w,h,pad,pal,ms,1-q,pal.gridLabel);
        drawEmptyTextCenterEraser(ctx,w,h,pad,ms,1-q);
      }
      this.viewWindowSecs=this.windowSecs;
      eraseLeft(ctx,w,h,pad.left);
      return;
    }

    // Original F(...) and I(...) value interpolation & Y scale
    const oldSpan=this.rangeInitialized?this.rangeMax-this.rangeMin:1;
    const base=AUTHOR.valueLerpBase;
    const frac=clamp(Math.abs(this.value-this.smoothedValue)/(oldSpan||1));
    const lerpAlpha=base+(1-frac)*AUTHOR.dynamicLerpBonus;
    if(valid)this.smoothedValue=frameLerp(this.smoothedValue,this.value,lerpAlpha,dt);

    // Keep existing Fable reference/peak/Y scaling on its logical window.
    // It is deliberately independent of the fixed display window below.
    this.viewWindowSecs=u<.03?this.windowSecs:
      frameLerp(this.viewWindowSecs,this.windowSecs,.10,dt);
    const wall=this.nowSeconds();
    const latest=visibleSeries.at(-1).time, previous=visibleSeries.at(-2).time;
    const windowSecs=Math.max(this.viewWindowSecs,(latest-previous+2)/(1-AUTHOR.futureRatio));
    const now=heldTrafficTime(wall,windowSecs,previous,latest);
    const right=now+windowSecs*AUTHOR.futureRatio;
    const left=right-windowSecs;
    const rangeSeries=visibleSeries.filter(row=>row.time>=left-2&&row.time<=right);
    if(rangeSeries.length<2) {eraseLeft(ctx,w,h,pad.left);return;}

    const cursor=this.displayTime(wall,u,!this.loading&&!transition&&valid);
    const viewRight=cursor+this.displayWindowSecs*AUTHOR.futureRatio;
    const viewLeft=viewRight-this.displayWindowSecs;
    const visible=(this.displayRows??visibleSeries).filter(row=>row.time<=viewRight);
    if(this.displayRows&&visible.filter(row=>row.time>=viewLeft-2).length<2) {
      this.drawnPoints=null;
      eraseLeft(ctx,w,h,pad.left);return;
    }
    const first=visible.findIndex(row=>row.time>=viewLeft-2);
    // Match Cali's off-screen spline context under the left fade. With no
    // in-window samples keep the last pair for the already drawn trailing edge.
    const selected=first>=0?visible.slice(Math.max(0,first-2)):visible.slice(-2);
    if(selected.length<2) {eraseLeft(ctx,w,h,pad.left);return;}
    const lastTime=visibleSeries.at(-1)?.time;
    const recent=visibleSeries.filter(p=>p.time >= (lastTime??now)-windowSecs);
    const maxRecent=recent.reduce((a,r)=>Math.max(a,r.value),0);
    const reference=maxRecent<=this.referenceThreshold?this.referenceThreshold:0;
    const targetRange=computeRange(rangeSeries,this.smoothedValue,reference);
    if(!this.rangeInitialized) {
      this.rangeMin=targetRange.min;this.rangeMax=targetRange.max;
      this.rangeInitialized=true;
    } else {
      this.rangeMin=frameLerp(this.rangeMin,targetRange.min,lerpAlpha,dt);
      this.rangeMax=frameLerp(this.rangeMax,targetRange.max,lerpAlpha,dt);
      const tol=0.5*(this.rangeMax-this.rangeMin)/chartH||.001;
      if(Math.abs(this.rangeMin-targetRange.min)<tol)this.rangeMin=targetRange.min;
      if(Math.abs(this.rangeMax-targetRange.max)<tol)this.rangeMax=targetRange.max;
    }
    const span=this.rangeMax-this.rangeMin||.001;
    const toX=time=>pad.left+(time-viewLeft)/this.displayWindowSecs*chartW;
    const toY=value=>pad.top+(1-(value-this.rangeMin)/span)*chartH;
    const centerY=pad.top+chartH/2;
    const amplitude=chartH*AUTHOR.waveAmplitudeRatio;
    const actualY=value=>clamp(toY(value),pad.top,h-pad.bottom);
    const morph=(y,x)=> {
      if(u>=1)return y;
      const pos=clamp((x-pad.left)/chartW);
      const simulated=preloadY(pos,h);
      return simulated+(y-simulated)*revealAtX(u,x,pad.left,chartW);
    };
    const newestDrawn=selected.at(-1);
    const plotValue=newestDrawn.value;
    if(this.displayRows) {
      const from=this.displayValue??plotValue;
      if(u>=1 && valid && !this.loading && !transition) {
        // Adapt Liveline 0.0.7's live-value easing to the visible tip alone.
        // Late reports may advance the Y range before the tail accepts a point.
        // Do not let raw-value easing accelerate that separate displayed value.
        const range=this.rangeMax-this.rangeMin||1;
        const gap=clamp(Math.abs(plotValue-from)/range);
        const tipAlpha=base+(1-gap)*AUTHOR.dynamicLerpBonus;
        const tip=frameLerp(from,plotValue,tipAlpha,dt);
        this.displayValue=Math.abs(tip-plotValue)<range*0.001?plotValue:tip;
      } else {
        this.displayValue=frameLerp(from,plotValue,lerpAlpha,dt);
      }
    }
    const displayedValue=this.displayRows?this.displayValue:
      (newestDrawn.time===latest?this.smoothedValue:plotValue);
    const points=selected.map((row,i)=>{
      const x=toX(row.time);
      return [x,morph(actualY(i===selected.length-1?displayedValue:row.value),x)];
    });
    const currentX=toX(cursor);
    const endX=u<1? currentX+(pad.left+chartW-currentX)*(1-u):currentX;
    // An accepted point in the small right gutter can lead the display clock.
    // Never draw the cursor backwards through that point.
    if(endX>=points.at(-1)[0])
      points.push([endX,morph(actualY(displayedValue),endX)]);

    // Resample both shapes at identical screen x positions: no reveal/restart.
    if(transition){
      const progress=clamp((ms-transition.start)/650),ease=progress*progress*(3-2*progress);
      const sample=(list,x)=>{
        if(x<=list[0][0])return list[0][1];
        for(let i=1;i<list.length;i++)if(x<=list[i][0]){
          const a=list[i-1],b=list[i],t=(x-a[0])/(b[0]-a[0]||1);
          return a[1]+(b[1]-a[1])*t;
        }
        return list.at(-1)[1];
      };
      const targetPoints=points.slice();
      points.length=0;
      for(let i=0;i<=100;i++){
        const x=pad.left+chartW*i/100,from=sample(transition.from,x),to=sample(targetPoints,x);
        points.push([x,from+(to-from)*ease]);
      }
    }
    this.drawnPoints=points.map(p=>p.slice());

    // Original v(...) stroke/fill formula and clipping (minus dot & guide).
    const lineAlpha=u<1?breath(ms)+(1-breath(ms))*u:1;
    const fillAlpha=u<1?u:1;
    const strokeColor=u<1?mixRGBA(pal.gridLabel,pal.line,Math.min(1,3*u)):pal.line;
    ctx.save();
    ctx.beginPath();ctx.rect(pad.left-1,pad.top,chartW+2,chartH);ctx.clip();
    if(fillAlpha>.01) {
      const grad=ctx.createLinearGradient(0,pad.top,0,h-pad.bottom);
      grad.addColorStop(0,pal.fillTop);grad.addColorStop(1,pal.fillBottom);
      ctx.beginPath();ctx.moveTo(points[0][0],h-pad.bottom);
      ctx.lineTo(...points[0]);monotonePath(ctx,points);
      ctx.lineTo(points.at(-1)[0],h-pad.bottom);ctx.closePath();
      ctx.globalAlpha=fillAlpha;ctx.fillStyle=grad;ctx.fill();
    }
    ctx.globalAlpha=lineAlpha;ctx.beginPath();ctx.moveTo(...points[0]);
    monotonePath(ctx,points);
    ctx.strokeStyle=strokeColor;ctx.lineWidth=pal.lineWidth;
    ctx.lineJoin='round';ctx.lineCap='round';ctx.stroke();ctx.restore();

    // The original invisible 'emptyText' P() still erases the center of
    // the line during reveal; omit it and the effect looks noticeably different.
    if(1-u>.01 && !this.loading) {
      const alpha=(1-q)*(1-u);
      if(alpha>.01)drawEmptyTextCenterEraser(ctx,w,h,pad,ms,alpha);
    }
    eraseLeft(ctx,w,h,pad.left);
  }
}

export { HomeDashCollapse, heldTrafficTime };
