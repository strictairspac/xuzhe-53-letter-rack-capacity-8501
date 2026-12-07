import type { ZoneDelivery } from './types'

/**
 * 班末公报隐私引擎（纯函数，不依赖 DOM / localStorage，浏览器与命令行共用）。
 *
 * 保密线：任何目的区实投封数少于 MIN_PUBLIC（3）封即留空；
 * 全街合计只有在不会借由“公报数字相减”反推出受保密小计数时才可公布；
 * 历次公报一并纳入相减检验，保证跨期也算不出确数。
 */

export const MIN_PUBLIC = 3
export type Scope = 'zone' | 'total'
export type ReleaseCode =
  | 'published'
  | 'withheld-below-threshold'
  | 'withheld-total-leaks-small-zone'
  | 'withheld-difference-history'

export type PeriodCell = { period: string; zone: string; value: number }
export type BulletinRequestInput = { scope: Scope; zone?: string; requestedBy: string }

/** 历次公报中已经对外公布过的线性形式（只含当时放行的数字）。 */
export type HistoryEntry = {
  period: string
  cells: PeriodCell[]
  releasedForms: ReleasedForm[]
}

export type ReleasedForm = { period: string; scope: Scope; zone?: string; coeff: Record<string, number> }

export type ZoneDecision = {
  zone: string
  trueValue: number
  released: boolean
  publicValue: number | null
  code: ReleaseCode
  note: string
}

export type TotalDecision = {
  trueValue: number
  released: boolean
  publicValue: number | null
  code: ReleaseCode
  note: string
}

export type RequestOutcome = {
  requestedBy: string
  scope: Scope
  zone?: string
  released: boolean
  publicValue: number | null
  note: string
}

export type BulletinDecision = {
  bulletinId: string
  period: string
  issuedAt: string
  cells: PeriodCell[]
  zones: ZoneDecision[]
  total: TotalDecision
  requests: RequestOutcome[]
  historyCount: number
}

export const cellKey = (period: string, zone: string) => `${period}␟${zone}`

const isSmall = (value: number) => value < MIN_PUBLIC

/** 把一个目的区在某期的实投封数展开成全部目的区（缺测区按 0 处理，0 同样低于公开线）。 */
export function toCells(period: string, delivery: ZoneDelivery, allZones: string[]): PeriodCell[] {
  return allZones
    .slice()
    .sort((a, b) => a.localeCompare(b, 'zh-CN'))
    .map(zone => ({ period, zone, value: Math.floor(delivery.zones[zone] ?? 0) }))
}

function zoneForm(cell: PeriodCell): ReleasedForm {
  return { period: cell.period, scope: 'zone', zone: cell.zone, coeff: { [cellKey(cell.period, cell.zone)]: 1 } }
}

function totalForm(cells: PeriodCell[]): ReleasedForm {
  const coeff: Record<string, number> = {}
  for (const cell of cells) coeff[cellKey(cell.period, cell.zone)] = 1
  return { period: cells[0]?.period ?? '', scope: 'total', coeff }
}

type Leak = { a: ReleasedForm; b: ReleasedForm; support: string[]; value: number }

function formValue(form: ReleasedForm, lookup: Map<string, number>): number {
  let sum = 0
  for (const [key, coeff] of Object.entries(form.coeff)) sum += coeff * (lookup.get(key) ?? 0)
  return sum
}

/**
 * 相减检验：任意两个已公布（或拟公布）形式相减，若差额只由“受保密小计数”的格支撑，
 * 且差额本身小于公开线，即可反推出确数 —— 判定为泄露。
 * 同时覆盖同一场公报（合计−分区）与历次公报（跨期合计/分区相减）。
 */
export function findSuppressedLeak(forms: ReleasedForm[], lookup: Map<string, number>): Leak | undefined {
  const suppressed = (key: string) => isSmall(lookup.get(key) ?? 0)
  for (let i = 0; i < forms.length; i += 1) {
    for (let j = 0; j < forms.length; j += 1) {
      if (i === j) continue
      const diff: Record<string, number> = {}
      for (const [key, coeff] of Object.entries(forms[i].coeff)) diff[key] = (diff[key] ?? 0) + coeff
      for (const [key, coeff] of Object.entries(forms[j].coeff)) diff[key] = (diff[key] ?? 0) - coeff
      for (const sign of [1, -1]) {
        const support = Object.entries(diff).filter(([, c]) => c * sign > 0).map(([key]) => key)
        if (!support.length || !support.every(suppressed)) continue
        const value = support.reduce((sum, key) => sum + (lookup.get(key) ?? 0), 0)
        if (value > 0 && value < MIN_PUBLIC) {
          return { a: forms[i], b: forms[j], support, value }
        }
      }
    }
  }
  return undefined
}

function stableHash(text: string): string {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0')
}

/** 稳定的对象规范化（键排序），保证同一决定每次序列化字节一致，重试取到同一份原稿。 */
export function canonicalString(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonicalString).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, nested]) => `${JSON.stringify(key)}:${canonicalString(nested)}`)
  return `{${entries.join(',')}}`
}

export type DecideInput = {
  period: string
  delivery: ZoneDelivery
  allZones: string[]
  requests: BulletinRequestInput[]
  history?: HistoryEntry[]
  issuedAt?: string
}

/**
 * 一次性、与请求顺序无关地给出整份公报的放行决定：
 * 分区先按公开线定生死，合计再对“本期放行分区 + 历次已公布形式”做相减检验。
 * 东巷与班长同时提交不同口径，也取自同一决定，顺序不影响结果。
 */
export function decideBulletin(input: DecideInput): BulletinDecision {
  const { period, delivery, allZones, requests } = input
  const history = input.history ?? []
  const cells = toCells(period, delivery, allZones)
  const lookup = new Map<string, number>()
  for (const entry of history) for (const cell of entry.cells) lookup.set(cellKey(cell.period, cell.zone), cell.value)
  for (const cell of cells) lookup.set(cellKey(period, cell.zone), cell.value)

  // 1) 分区口径：达到公开线才放行。
  const zones: ZoneDecision[] = cells.map(cell => {
    const small = isSmall(cell.value)
    return {
      zone: cell.zone,
      trueValue: cell.value,
      released: !small,
      publicValue: small ? null : cell.value,
      code: small ? 'withheld-below-threshold' : 'published',
      note: small
        ? `实投 ${cell.value} 封，少于 ${MIN_PUBLIC} 封公开线，按保密线留空。`
        : `实投 ${cell.value} 封，达到 ${MIN_PUBLIC} 封公开线，准予公布。`,
    }
  })

  const releasedZoneForms = cells.filter(cell => !isSmall(cell.value)).map(zoneForm)
  const historyForms = history.flatMap(entry => entry.releasedForms)
  const candidateTotal = totalForm(cells)

  // 2) 合计口径：纳入本期放行分区与历次已公布形式做相减检验。
  const samePeriodLeak = findSuppressedLeak([candidateTotal, ...releasedZoneForms], lookup)
  const historyLeak = findSuppressedLeak([candidateTotal, ...historyForms], lookup)
  const totalReleased = !samePeriodLeak && !historyLeak
  const total: TotalDecision = totalReleased
    ? {
        trueValue: delivery.total,
        released: true,
        publicValue: delivery.total,
        code: 'published',
        note: `各目的区均达到公开线且无相减风险，公布全街实投 ${delivery.total} 封。`,
      }
    : {
        trueValue: delivery.total,
        released: false,
        publicValue: null,
        code: historyLeak ? 'withheld-difference-history' : 'withheld-total-leaks-small-zone',
        note: historyLeak
          ? '全街合计留空：与历次公报数字相减会反推出受保密分区的确数（少于 3 封）。'
          : '全街合计留空：一旦公布，用合计减去已公布的分区封数，即可反推出受保密分区的确数（少于 3 封），故不予公布。',
      }

  // 3) 逐条回应两个口径的请求，结论全部取自上面的同一决定。
  const zoneByName = new Map(zones.map(decision => [decision.zone, decision]))
  const requestOutcomes: RequestOutcome[] = requests.map(request => {
    if (request.scope === 'total') {
      return {
        requestedBy: request.requestedBy,
        scope: 'total',
        released: total.released,
        publicValue: total.publicValue,
        note: total.note,
      }
    }
    const decision = zoneByName.get(request.zone ?? '')
    if (!decision) {
      return {
        requestedBy: request.requestedBy,
        scope: 'zone',
        zone: request.zone,
        released: false,
        publicValue: null,
        note: `目的区“${request.zone ?? ''}”不在本班公报范围。`,
      }
    }
    return {
      requestedBy: request.requestedBy,
      scope: 'zone',
      zone: decision.zone,
      released: decision.released,
      publicValue: decision.publicValue,
      note: decision.note,
    }
  })

  // 指纹只依赖班期、真值与“请求集合”（排序后），不依赖两人提交的先后，保证同时/乱序提交同稿同号。
  const requestSet = requests
    .map(r => [r.requestedBy, r.scope, r.zone ?? ''])
    .sort((a, b) => a.join('␟').localeCompare(b.join('␟')))
  const fingerprint = stableHash(
    canonicalString({ period, cells: cells.map(cell => [cell.zone, cell.value]), requests: requestSet }),
  )

  return {
    bulletinId: `BM-${fingerprint}`,
    period,
    issuedAt: input.issuedAt ?? new Date().toISOString(),
    cells,
    zones,
    total,
    requests: requestOutcomes,
    historyCount: history.length,
  }
}

/** 供历次公报台账使用：本期实际对外放出的线性形式（合计被留空时不含 total）。 */
export function releasedFormsOf(period: string, decision: BulletinDecision): ReleasedForm[] {
  const forms: ReleasedForm[] = decision.cells
    .filter(cell => !isSmall(cell.value))
    .map(cell => zoneForm(cell))
  if (decision.total.released) forms.push(totalForm(decision.cells))
  return forms.map(form => ({ ...form, period }))
}
