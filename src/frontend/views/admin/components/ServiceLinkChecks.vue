<script setup>
const props=defineProps({card:{type:Object,required:true},nodes:{type:Array,required:true},tasks:{type:Array,required:true},disabled:Boolean});
const emit=defineEmits(['update']);
const update=changes=>emit('update',{...props.card,...changes});
const setCheck=(i,change)=>update({checks:props.card.checks.map((x,n)=>n===i?{...x,...change}:x)});
const remove=i=>update({checks:props.card.checks.filter((_,n)=>n!==i)});
const available=id=>props.tasks.filter(t=>t.nodeId===id);
const setColor=changes=>update({latencyColor:{enabled:false,referenceMs:50,redOffsetMs:20,...props.card.latencyColor,...changes}});
function add(){
  const existing=props.card.checks??[];
  const free=props.tasks.find(t=>!existing.some(c=>c.nodeId===t.nodeId&&c.taskId===t.taskId));
  if(free) update({latencyMode:props.card.latencyMode??'max',checks:[...existing,{nodeId:free.nodeId,taskId:free.taskId,latencyThresholdMs:180,lossThresholdPercent:10}]});
}
</script>
<template>
  <fieldset class="composition" :disabled="disabled">
    <legend>链路判定</legend>
    <p v-if="!card.checks?.length">未配置检查，仅展示流量。</p>
    <template v-else>
      <label class="aggregate">延迟汇总
        <span class="check-select">
          <select :value="card.latencyMode || 'max'" @change="update({latencyMode:$event.target.value})">
            <option value="max">最大值</option><option value="min">最小值</option>
            <option value="avg">平均值</option><option value="sum">总和</option>
          </select>
        </span>
      </label>
      <label class="color-toggle">
        <input type="checkbox" :checked="card.latencyColor?.enabled" @change="setColor({enabled:$event.target.checked})" />
        按参考延迟为曲线变色
      </label>
      <div v-if="card.latencyColor?.enabled" class="check">
        <label>参考延迟（ms）<input type="number" min="0" max="10000" step="0.1" :value="card.latencyColor.referenceMs" @input="setColor({referenceMs:$event.target.valueAsNumber})" /></label>
        <label>红色增量（ms）<input type="number" min="0.1" max="10000" step="0.1" :value="card.latencyColor.redOffsetMs" @input="setColor({redOffsetMs:$event.target.valueAsNumber})" /></label>
      </div>
      <div v-for="(check,i) in card.checks" :key="i" class="check">
        <label>监控源节点
          <span class="check-select">
            <select :value="check.nodeId" @change="setCheck(i,{nodeId:$event.target.value,taskId:''})">
              <option v-if="!nodes.some(n=>n.id===check.nodeId)" :value="check.nodeId" disabled>源节点不可用</option>
              <option v-for="node in nodes.filter(n=>available(n.id).length)" :key="node.id" :value="node.id">{{node.name}}</option>
            </select>
          </span>
        </label>
        <label>监控任务
          <span class="check-select">
            <select :value="check.taskId" @change="setCheck(i,{taskId:$event.target.value})">
              <option v-if="!available(check.nodeId).some(t=>t.taskId===check.taskId)" :value="check.taskId" disabled>请选择可用任务</option>
              <option v-for="task in available(check.nodeId)" :key="task.taskId" :value="task.taskId"
                :disabled="card.checks.some((c,n)=>n!==i&&c.nodeId===check.nodeId&&c.taskId===task.taskId)">{{task.name}} · {{task.kind}}</option>
            </select>
          </span>
        </label>
        <label>延迟阈值（ms）<input type="number" min="1" max="10000" :value="check.latencyThresholdMs" @input="setCheck(i,{latencyThresholdMs:$event.target.valueAsNumber})" /></label>
        <label>实测丢包阈值（%）<input type="number" min="0" max="100" :value="check.lossThresholdPercent" @input="setCheck(i,{lossThresholdPercent:$event.target.valueAsNumber})" /></label>
        <button type="button" class="btn" @click="remove(i)">移除检查</button>
      </div>
    </template>
    <button type="button" class="btn" :disabled="(card.checks?.length||0)>=Math.min(8,tasks.length)" @click="add">＋ 添加检查</button>
  </fieldset>
</template>
<style scoped>
.composition{grid-column:1/-1;min-width:0;margin:.3rem 0 .65rem;padding:.75rem;border:1px solid var(--nz-border);border-radius:8px}
.composition legend{font-weight:600;padding:0 .3rem}
.composition p{font-size:.85rem;margin:.15rem 0 .6rem}
.composition label{display:flex;min-width:0;flex-direction:column;gap:.25rem}
.composition select,.composition input:not([type=checkbox]){box-sizing:border-box;width:100%;min-height:34px;padding:.35rem .5rem;background:var(--nz-card);color:var(--nz-fg);border:1px solid var(--nz-border);border-radius:6px}
/* Match the existing chain-card node selector without changing native select behavior. */
.check-select{position:relative;display:block;min-width:0}
.composition .check-select select{appearance:none;display:block;padding-inline-end:36px;text-overflow:ellipsis}
.check-select::after{content:"";position:absolute;inset-inline-end:14px;top:50%;width:6px;height:6px;
 border-right:1px solid var(--nz-fg);border-bottom:1px solid var(--nz-fg);transform:translateY(-65%) rotate(45deg);pointer-events:none}
@media(forced-colors:active){.composition .check-select select{appearance:auto}.check-select::after{display:none}}
.aggregate{max-width:14rem}
.composition .color-toggle{flex-direction:row;align-items:center;gap:.45rem;margin:.55rem 0}
.check{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));align-items:end;gap:.55rem .65rem;margin:.65rem 0}
.check .btn{justify-self:start}
@media(max-width:360px){.check{grid-template-columns:minmax(0,1fr)}}
</style>
