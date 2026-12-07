import { decideBulletin, type BulletinRequestInput, type HistoryEntry } from './bulletin.ts'
import {
  buildPrivateLedger,
  buildPublicBulletin,
  freezeFile,
  renderBulletinMarkdown,
  type FrozenFile,
} from './bulletinBuild.ts'
import type { Snapshot } from './types.ts'

/**
 * 浏览器端班末公报装配。围绕一份已签发演算快照生成：
 * 先在内存里定出“准许公开的数”（内部台账），再产出对外公报；
 * 冻结后的文件按 bulletinId 缓存，下载失败重试始终取回同一份原稿，不重新计算。
 */
const frozenCache = new Map<string, FrozenFile[]>()

function downloadFrozen(file: FrozenFile) {
  const url = URL.createObjectURL(new Blob([file.content], { type: file.contentType }))
  const anchor = Object.assign(document.createElement('a'), { href: url, download: file.filename })
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export type BulletinPackage = {
  bulletinId: string
  publicFiles: FrozenFile[]
  ledgerFile: FrozenFile
}

export async function buildBulletinPackage(
  run: Snapshot,
  requests: BulletinRequestInput[],
  history: HistoryEntry[] = [],
): Promise<BulletinPackage> {
  const delivery = run.result.zoneDelivery
  if (!delivery) throw new Error('这份演算没有分区实投数据，无法生成公报。')

  const allZones = [...new Set(run.result.plot.marks.map(mark => String(mark.group ?? '')))]
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b, 'zh-CN'))
  const period = run.at.slice(0, 10)

  const decision = decideBulletin({ period, delivery, allZones, requests, history, issuedAt: run.at })
  const publicBulletin = buildPublicBulletin(decision, run.id)
  const ledger = buildPrivateLedger(decision, delivery, run.id)
  const markdown = renderBulletinMarkdown(publicBulletin)

  const publicFiles = [
    await freezeFile(`${decision.bulletinId}-班末公报.json`, 'application/json;charset=utf-8', publicBulletin),
    await freezeFile(`${decision.bulletinId}-班末公报.md`, 'text/markdown;charset=utf-8', markdown, markdown),
  ]
  const ledgerFile = await freezeFile(`${decision.bulletinId}-内部准许公开台账.json`, 'application/json;charset=utf-8', ledger)
  const files = [...publicFiles, ledgerFile]
  frozenCache.set(decision.bulletinId, files)
  return { bulletinId: decision.bulletinId, publicFiles, ledgerFile }
}

/** 下载对外公报；若此前已冻结则直接取回原稿，保证重试字节、摘要完全一致。 */
export function downloadBulletin(bulletinId: string): boolean {
  const cached = frozenCache.get(bulletinId)
  if (!cached) return false
  cached.filter(file => !file.filename.includes('内部')).forEach(downloadFrozen)
  return true
}

export function downloadLedger(bulletinId: string): boolean {
  const cached = frozenCache.get(bulletinId)
  if (!cached) return false
  const ledger = cached.find(file => file.filename.includes('内部'))
  if (!ledger) return false
  downloadFrozen(ledger)
  return true
}
