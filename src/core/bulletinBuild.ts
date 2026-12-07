import {
  MIN_PUBLIC,
  canonicalString,
  releasedFormsOf,
  type BulletinDecision,
  type HistoryEntry,
  type ReleasedForm,
} from './bulletin.ts'
import type { ZoneDelivery } from './types.ts'

export type FrozenFile = {
  filename: string
  contentType: string
  content: string
  sha256: string
  frozenAt: string
  bytes: number
}

export type PublicBulletin = {
  bulletinId: string
  kind: 'public-bulletin'
  period: string
  issuedAt: string
  thresholdRule: string
  zones: Array<{ zone: string; actualDelivered: number | null; status: 'published' | 'withheld'; note: string }>
  streetTotal: { actualDelivered: number | null; status: 'published' | 'withheld'; note: string }
  requests: BulletinDecision['requests']
  sourceRunId: string
}

export type PrivateLedger = {
  bulletinId: string
  kind: 'private-release-ledger'
  period: string
  createdAt: string
  minPublic: number
  sourceRunId: string
  trueCounts: { zones: Record<string, number>; total: number; held: number }
  allowedToPublish: Record<string, number>
  withheld: Array<{ key: string; scope: 'zone' | 'total'; trueValue: number; code: string; reason: string }>
  requests: BulletinDecision['requests']
  releasedForms: ReleasedForm[]
  historyCount: number
}

/**
 * 公开稿脱敏说明：只讲规则与处置，绝不出现留空项的具体封数。
 * 含真值的原始说明（decision.note）仅保留在内部准许公开台账。
 */
function publicZoneNote(zone: BulletinDecision['zones'][number]): string {
  return zone.released
    ? zone.note
    : `本区实投封数少于 ${MIN_PUBLIC} 封公开线，按保密线留空（确数仅登记于内部台账，不对外公布）。`
}

function publicTotalNote(total: BulletinDecision['total']): string {
  if (total.released) return total.note
  if (total.code === 'withheld-difference-history') {
    return '全街合计留空：与历次公报数字相减会反推出受保密分区的确数，故不予公布。'
  }
  return '全街合计留空：一旦公布，用合计减去已公布的分区封数即可反推出受保密分区的确数，故不予公布。'
}

export function buildPublicBulletin(decision: BulletinDecision, sourceRunId: string): PublicBulletin {
  return {
    bulletinId: decision.bulletinId,
    kind: 'public-bulletin',
    period: decision.period,
    issuedAt: decision.issuedAt,
    thresholdRule: `目的区实投封数少于 ${MIN_PUBLIC} 封公开线一律留空；全街合计若能借由公报数字相减反推出留空分区确数，同样留空。`,
    zones: decision.zones.map(zone => ({
      zone: zone.zone,
      actualDelivered: zone.publicValue,
      status: zone.released ? 'published' : 'withheld',
      note: publicZoneNote(zone),
    })),
    streetTotal: {
      actualDelivered: decision.total.publicValue,
      status: decision.total.released ? 'published' : 'withheld',
      note: publicTotalNote(decision.total),
    },
    requests: decision.requests.map(outcome => ({
      ...outcome,
      note: outcome.released
        ? outcome.note
        : outcome.scope === 'total'
          ? publicTotalNote(decision.total)
          : `该目的区实投封数少于 ${MIN_PUBLIC} 封公开线，按保密线留空。`,
    })),
    sourceRunId,
  }
}

export function buildPrivateLedger(
  decision: BulletinDecision,
  delivery: ZoneDelivery,
  sourceRunId: string,
): PrivateLedger {
  const allowed: Record<string, number> = {}
  for (const zone of decision.zones) if (zone.released) allowed[zone.zone] = zone.trueValue
  if (decision.total.released) allowed.__streetTotal = decision.total.trueValue

  const withheld: PrivateLedger['withheld'] = decision.zones
    .filter(zone => !zone.released)
    .map(zone => ({ key: zone.zone, scope: 'zone' as const, trueValue: zone.trueValue, code: zone.code, reason: zone.note }))
  if (!decision.total.released) {
    withheld.push({
      key: '__streetTotal',
      scope: 'total',
      trueValue: decision.total.trueValue,
      code: decision.total.code,
      reason: decision.total.note,
    })
  }

  return {
    bulletinId: decision.bulletinId,
    kind: 'private-release-ledger',
    period: decision.period,
    createdAt: decision.issuedAt,
    minPublic: MIN_PUBLIC,
    sourceRunId,
    trueCounts: {
      zones: Object.fromEntries(decision.cells.map(cell => [cell.zone, cell.value])),
      total: delivery.total,
      held: delivery.held,
    },
    allowedToPublish: allowed,
    withheld,
    requests: decision.requests,
    releasedForms: releasedFormsOf(decision.period, decision),
    historyCount: decision.historyCount,
  }
}

export function buildHistoryEntry(decision: BulletinDecision): HistoryEntry {
  return {
    period: decision.period,
    cells: decision.cells.map(cell => ({ ...cell })),
    releasedForms: releasedFormsOf(decision.period, decision),
  }
}

async function digestHex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text)
  if (typeof globalThis.crypto?.subtle !== 'undefined') {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes)
    return Array.from(new Uint8Array(digest)).map(byte => byte.toString(16).padStart(2, '0')).join('')
  }
  // 命令行环境无 WebCrypto 时的回退（与页面路径不同，仅用于本地核验脚本）。
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return 'fallback-' + (h >>> 0).toString(16).padStart(8, '0')
}

/** 锁定原稿：规范化序列化并计算摘要；同一份决定反复冻结得到同一字节，下载失败重试仍取原稿。 */
export async function freezeFile(filename: string, contentType: string, payload: unknown, rawText?: string): Promise<FrozenFile> {
  const content = rawText ?? canonicalString(payload)
  return {
    filename,
    contentType,
    content,
    sha256: await digestHex(content),
    frozenAt: new Date().toISOString(),
    bytes: new TextEncoder().encode(content).length,
  }
}

export function renderBulletinMarkdown(bulletin: PublicBulletin): string {
  const lines = [
    `# 落信里转递组 · 班末公报`,
    ``,
    `- 公报编号：${bulletin.bulletinId}`,
    `- 班期：${bulletin.period}`,
    `- 签发时间：${bulletin.issuedAt}`,
    `- 数据出处：演算快照 ${bulletin.sourceRunId.slice(0, 8)}`,
    ``,
    `## 公开口径`,
    ``,
    `规则：${bulletin.thresholdRule}`,
    ``,
    `### 各目的区实投封数`,
    ``,
    `| 目的区 | 实投封数 | 说明 |`,
    `| --- | --- | --- |`,
    ...bulletin.zones.map(row => `| ${row.zone} | ${row.actualDelivered === null ? '（留空·保密）' : `${row.actualDelivered} 封`} | ${row.note} |`),
    ``,
    `### 全街实投封数`,
    ``,
    `- 全街实投：${bulletin.streetTotal.actualDelivered === null ? '（留空·保密）' : `${bulletin.streetTotal.actualDelivered} 封`}`,
    `- 说明：${bulletin.streetTotal.note}`,
    ``,
    `## 本次申请与处置`,
    ``,
    `| 申请人 | 口径 | 目的区 | 是否公布 | 给数 | 依据 |`,
    `| --- | --- | --- | --- | --- | --- |`,
    ...bulletin.requests.map(row =>
      `| ${row.requestedBy} | ${row.scope === 'total' ? '全街实投' : '本区实投'} | ${row.zone ?? '—'} | ${row.released ? '公布' : '留空'} | ${row.publicValue === null ? '—' : `${row.publicValue} 封`} | ${row.note} |`,
    ),
    ``,
  ]
  return lines.join('\n')
}
