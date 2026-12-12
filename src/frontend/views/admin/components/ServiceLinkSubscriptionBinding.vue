<script setup>
const props = defineProps({
  card: { type: Object, required: true },
  options: { type: Array, required: true },
  nodes: { type: Array, required: true },
  loaded: Boolean,
  disabled: Boolean,
})
const emit = defineEmits(['update'])
const selected = () => props.card.estimateNodes ?? []
const update = changes => emit('update', { ...props.card, ...changes })
function setSubscription(id) {
  update(id ? { subscriptionId: id } : {
    subscriptionId: '', estimateNodes: [], estimateDirection: 'both',
    estimateMultiplier: 1, showSubscriptionDetails: false,
  })
}
function addNode(event) {
  const id = event.target.value
  if (id && selected().length < 8 && !selected().includes(id) && props.nodes.some(node => node.id === id)) {
    update({ estimateNodes: [...selected(), id] })
  }
  event.target.value = ''
}
</script>
<template>
  <fieldset class="subscription-binding" :disabled="disabled">
    <legend>订阅用量</legend>
    <label>绑定订阅
      <select :value="card.subscriptionId ?? ''" :disabled="!loaded" @change="setSubscription($event.target.value)">
        <option value="">不绑定</option>
        <option v-if="card.subscriptionId && !options.some(item => item.id === card.subscriptionId)"
          :value="card.subscriptionId" disabled>原订阅暂不可用</option>
        <option v-for="item in options" :key="item.id" :value="item.id">{{ item.name }}</option>
      </select>
    </label>
    <p v-if="!loaded">等待下方订阅列表加载。</p>
    <p v-else-if="!options.length">可在下方添加订阅后绑定。</p>
    <template v-if="card.subscriptionId">
      <p>额度以服务商订阅为准。关联节点后，面板在最近一次校准的用量上累加节点流量估算。</p>
      <label>估算关联节点
        <select :disabled="selected().length >= 8 || !nodes.some(node => !selected().includes(node.id))" @change="addNode">
          <option value="">添加公开节点（最多 8 个）</option>
          <option v-for="node in nodes.filter(node => !selected().includes(node.id))" :key="node.id" :value="node.id">{{ node.name }}</option>
        </select>
      </label>
      <ul v-if="selected().length" class="estimate-nodes">
        <li v-for="id in selected()" :key="id">
          <span>{{ nodes.find(node => node.id === id)?.name ?? '节点已不可用' }}</span>
          <button class="btn" type="button" @click="update({ estimateNodes: selected().filter(nodeId => nodeId !== id) })">移除</button>
        </li>
      </ul>
      <div v-if="selected().length" class="estimate-settings">
        <label>估算方向
          <select :value="card.estimateDirection ?? 'both'" @change="update({ estimateDirection: $event.target.value })">
            <option value="both">上传＋下载</option>
            <option value="up">仅上传</option>
            <option value="down">仅下载</option>
          </select>
        </label>
        <label>倍率（大于 0，最多 1000）
          <input :value="card.estimateMultiplier ?? 1" type="number" min="0" max="1000" step="any" required
            @input="update({ estimateMultiplier: $event.target.value === '' ? '' : $event.target.valueAsNumber })" />
        </label>
      </div>
      <label class="subscription-detail-toggle">
        <input :checked="card.showSubscriptionDetails === true" type="checkbox"
          @change="update({ showSubscriptionDetails: $event.target.checked })" />
        前台允许查看订阅用量明细
      </label>
    </template>
  </fieldset>
</template>
<style scoped>
.subscription-binding{grid-column:1/-1;min-width:0;margin:.3rem 0 .65rem;padding:.75rem;border:1px solid var(--nz-border);border-radius:8px}
.subscription-binding legend{padding:0 .3rem;font-weight:600}
.subscription-binding label{display:flex;flex-direction:column;gap:.25rem;min-width:0}
.subscription-binding p{margin:.4rem 0 .6rem;font-size:.85rem}
.subscription-binding select,.subscription-binding input:not([type=checkbox]){width:100%;min-height:34px;padding:.35rem .5rem;background:var(--nz-card);color:var(--nz-fg);border:1px solid var(--nz-border);border-radius:6px}
.estimate-nodes{display:grid;gap:.35rem;padding:0;margin:.55rem 0;list-style:none}
.estimate-nodes li{display:flex;align-items:center;justify-content:space-between;gap:.6rem}
.estimate-nodes li span{overflow-wrap:anywhere}
.estimate-settings{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:.6rem;margin:.55rem 0}
.subscription-binding .subscription-detail-toggle{flex-direction:row;align-items:center;gap:.45rem;margin:.55rem 0 0}
</style>
