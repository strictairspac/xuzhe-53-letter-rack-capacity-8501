<script setup lang="ts">
import { computed, ref } from 'vue'
import { exportHandoff } from '../core/exports'
import { buildBulletinPackage, downloadBulletin, downloadLedger, type BulletinPackage } from '../core/bulletinClient'
import { meta, rowTime } from '../core/workspace'
import { useWorkspace, workspace } from '../store'
import ResultPanel from '../components/ResultPanel.vue'
import SectionHead from '../components/SectionHead.vue'

const app = useWorkspace()
const selected = ref('')
const note = ref('')
const error = ref('')
const notice = ref('')
const bulletin = ref<BulletinPackage | null>(null)
const busy = ref(false)
const run = computed(() => app.state.runs.find(row => row.id === selected.value) ?? app.state.runs[0])
const signed = computed(() => app.state.handoffs.find(item => item.runId === run.value?.id))
function choose(id: string) {
  selected.value = id
  note.value = ''
  error.value = ''
  notice.value = ''
  bulletin.value = null
}

// 东巷片区与班长两个口径同时提交，交给同一份隐私决定统一审查（与提交顺序无关）。
async function issueBulletin() {
  if (!run.value) return
  busy.value = true
  error.value = ''
  try {
    bulletin.value = await buildBulletinPackage(run.value, [
      { scope: 'zone', zone: '东巷', requestedBy: '东巷片区' },
      { scope: 'total', requestedBy: '班长' },
    ])
    notice.value = `公报 ${bulletin.value.bulletinId} 已按保密线定稿并锁定原稿，可下载；重试仍取同一稿。`
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '公报生成失败。'
  } finally {
    busy.value = false
  }
}
function retryDownload() {
  if (!bulletin.value || !downloadBulletin(bulletin.value.bulletinId)) {
    error.value = '原稿尚未生成，请先定稿公报。'
  }
}
</script>

<template>
  <main>
    <SectionHead :title="meta.modules[3]" hint="检查输入快照和演算结论，签发并导出交接凭证。" />
    <div v-if="run" class="work-grid">
      <div class="result-stack">
        <section class="panel"><h2>演算历史</h2><div class="run-list">
          <button v-for="row in app.state.runs" :key="row.id" class="run-choice" :aria-pressed="run.id === row.id" @click="choose(row.id)">
            <strong>{{ row.scenario }}</strong><small>{{ rowTime(row.at) }} · {{ row.inputs.length }} 条输入</small>
          </button>
        </div></section>
        <section class="panel">
          <div class="actions"><h2>交接凭证</h2><StatusPill :tone="signed ? 'good' : 'neutral'">{{ signed ? '已签发' : '待签发' }}</StatusPill></div>
          <p v-if="signed" class="signed-note">{{ signed.note }}<br /><small>{{ rowTime(signed.at) }}</small></p>
          <label v-else class="field"><span>交接说明</span><textarea v-model="note" rows="3" :disabled="app.state.role !== 'reviewer'" /></label>
          <div class="actions action-row">
            <AppButton v-if="!signed" primary :disabled="app.state.role !== 'reviewer'" @click="error = workspace.sign(run.id, note)">{{ meta.handoff }}</AppButton>
            <AppButton :disabled="!signed || app.state.role === 'reader'" @click="exportHandoff(run, signed)">导出凭证</AppButton>
          </div>
          <p v-if="error" class="feedback" role="alert">{{ error }}</p>
          <p v-if="!signed && app.state.role !== 'reviewer'">请切换到复核员签发。</p>
        </section>
        <section class="panel">
          <div class="actions"><h2>班末公报</h2><StatusPill :tone="bulletin ? 'good' : 'neutral'">{{ bulletin ? '已定稿' : '未定稿' }}</StatusPill></div>
          <p class="signed-note">少于 3 封的目的区留空保密；全街合计若可借公报数字相减反推出留空确数，也一并留空。东巷与班长两个口径同时提交、统一审查。</p>
          <div class="actions action-row">
            <AppButton primary :disabled="app.state.role !== 'reviewer' || busy" @click="issueBulletin">生成班末公报</AppButton>
            <AppButton :disabled="!bulletin" @click="retryDownload">下载公报（重试取原稿）</AppButton>
            <AppButton :disabled="!bulletin || app.state.role === 'reader'" @click="bulletin && downloadLedger(bulletin.bulletinId)">下载内部台账</AppButton>
          </div>
          <p v-if="notice" class="signed-note">{{ notice }}</p>
        </section>
      </div>
      <ResultPanel :result="run.result" />
    </div>
    <section v-else class="empty">暂无结果。<RouterLink class="app-link" to="/workbench">前往{{ meta.modules[2] }}</RouterLink></section>
  </main>
</template>
