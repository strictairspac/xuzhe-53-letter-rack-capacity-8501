#!/usr/bin/env node
/**
 * 班末公报生成与核验脚本（命令行）。
 * 用法：node scripts/issue-bulletin.mjs [period]
 *
 * 复用前端同一份演算规则（src/domain/analysis.ts）与公报隐私引擎（src/core/bulletin.ts），
 * 输出严格隔离到 out/bulletins/<period>/，脚本本身不在该目录内。
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { evaluate } from '../src/domain/analysis.ts'
import { tonightPeriod, tonightRecords } from '../src/domain/tonight.ts'
import { decideBulletin, MIN_PUBLIC } from '../src/core/bulletin.ts'
import {
  buildHistoryEntry,
  buildPrivateLedger,
  buildPublicBulletin,
  freezeFile,
  renderBulletinMarkdown,
} from '../src/core/bulletinBuild.ts'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const period = process.argv[2] ?? tonightPeriod
const outDir = join(root, 'out', 'bulletins', period)

// 今晚班型：按本区归袋（借位仅在允许方案下才出现；借位信仍归原目的区统计）。
const parameters = { clearance: 8, extra: 0, overflow: '按本区归袋', reserve: 10 }
const allItems = tonightRecords
const result = evaluate(allItems, parameters)
const delivery = result.zoneDelivery
if (!delivery) throw new Error('演算未产出分区实投数据')

// 三个目的区都在公报范围；中街今晚无出班批次，实投按 0 计并同样按保密线留空。
const zones = ['东巷', '中街', '西院']
const runId = 'cli-' + period

// 首次发布：此前没有任何公报，历史为空（README 与题意一致）。
const history = []
const requests = [
  { scope: 'zone', zone: '东巷', requestedBy: '东巷片区（片区申请）' },
  { scope: 'total', zone: undefined, requestedBy: '班长（全街申请）' },
]

const decision = decideBulletin({
  period,
  delivery,
  allZones: zones,
  requests,
  history,
  issuedAt: new Date().toISOString(),
})

const publicBulletin = buildPublicBulletin(decision, runId)
const ledger = buildPrivateLedger(decision, delivery, runId)
const historyEntry = buildHistoryEntry(decision)

await mkdir(outDir, { recursive: true })

// 第一步：先落内部准许公开台账（私密），再出对外公报。
const ledgerFile = await freezeFile(`${decision.bulletinId}-内部准许公开台账.json`, 'application/json;charset=utf-8', ledger)
const publicJson = await freezeFile(`${decision.bulletinId}-班末公报.json`, 'application/json;charset=utf-8', publicBulletin)
const markdown = renderBulletinMarkdown(publicBulletin)
const publicMd = await freezeFile(`${decision.bulletinId}-班末公报.md`, 'text/markdown;charset=utf-8', markdown, markdown)
const historyFile = await freezeFile(`${decision.bulletinId}-历史台账条目.json`, 'application/json;charset=utf-8', historyEntry)

for (const file of [ledgerFile, publicJson, publicMd, historyFile]) {
  await writeFile(join(outDir, file.filename), file.content + '\n', 'utf8')
}

// 重试核验：同一决定再次冻结必须得到完全一致的字节与摘要（下载失败重试仍取原稿）。
const retryJson = await freezeFile(publicJson.filename, publicJson.contentType, publicBulletin)
const retryMd = await freezeFile(publicMd.filename, publicMd.contentType, markdown, markdown)
const identical =
  retryJson.content === publicJson.content && retryJson.sha256 === publicJson.sha256 &&
  retryMd.content === publicMd.content && retryMd.sha256 === publicMd.sha256

console.log(JSON.stringify({
  period,
  outDir,
  threshold: MIN_PUBLIC,
  trueCounts: ledger.trueCounts,
  allowedToPublish: ledger.allowedToPublish,
  withheld: ledger.withheld.map(({ key, trueValue, code }) => ({ key, trueValue, code })),
  requestOutcomes: decision.requests.map(({ requestedBy, scope, zone, released, publicValue }) => ({
    requestedBy, scope, zone: zone ?? null, released, publicValue,
  })),
  files: [ledgerFile, publicJson, publicMd, historyFile].map(({ filename, sha256, bytes }) => ({ filename, sha256, bytes })),
  retryIdentical: identical,
}, null, 2))
