#!/usr/bin/env node
/**
 * 公报隐私引擎核验（无断言框架，失败即非零退出）。
 * 覆盖：3 封保密线、合计相减反推、历次公报跨期相减、两口径同时/乱序提交、
 * 借位归原目的区、留桌另算、原稿冻结一致性。
 */
import assert from 'node:assert/strict'
import { evaluate } from '../src/domain/analysis.ts'
import { decideBulletin, MIN_PUBLIC, releasedFormsOf, findSuppressedLeak, cellKey } from '../src/core/bulletin.ts'
import { buildHistoryEntry, buildPrivateLedger, buildPublicBulletin, freezeFile, renderBulletinMarkdown } from '../src/core/bulletinBuild.ts'
import { tonightRecords } from '../src/domain/tonight.ts'

const ZONES = ['东巷', '中街', '西院']
const req = (scope, zone, by) => ({ scope, zone, requestedBy: by })
const zoneValue = (decision, zone) => decision.zones.find(row => row.zone === zone).publicValue

// 1) 今晚真实配载：东巷 3、西院 1（中街无批次 → 0）。
{
  const result = evaluate(tonightRecords, { clearance: 8, extra: 0, overflow: '按本区归袋', reserve: 10 })
  assert.deepEqual(result.zoneDelivery.zones, { 东巷: 3, 西院: 1 }, '实投按原目的区汇总')
  assert.equal(result.zoneDelivery.total, 4)
  assert.equal(result.zoneDelivery.held, 0, '今晚无留桌')

  const decision = decideBulletin({
    period: '2026-12-07', delivery: result.zoneDelivery, allZones: ZONES,
    requests: [req('zone', '东巷', '东巷片区'), req('total', undefined, '班长')],
    history: [],
  })
  assert.equal(zoneValue(decision, '东巷'), 3, '东巷达到 3 封可公布')
  assert.equal(zoneValue(decision, '西院'), null, '西院 1 封必须留空')
  assert.equal(zoneValue(decision, '中街'), null, '中街 0 封必须留空')
  assert.equal(decision.total.publicValue, null, '全街合计必须留空（4-3 反推出 1）')
  assert.equal(decision.total.code, 'withheld-total-leaks-small-zone')
  assert.deepEqual(decision.requests.map(r => r.publicValue), [3, null], '两个口径各自回应')

  // 公开公报里不能出现任何被留空区的真值（含说明文字），具体封数只能进内部台账。
  const pub = buildPublicBulletin(decision, 'run-x')
  const serialized = JSON.stringify(pub)
  assert.ok(!serialized.includes('"actualDelivered":1'), '公开稿不得含西院真值 1')
  assert.ok(!serialized.includes('"actualDelivered":4'), '公开稿不得含全街真值 4')
  const md = renderBulletinMarkdown(pub)
  for (const banned of ['0 封', '1 封', '4 封']) {
    assert.ok(!md.includes(banned), `公开说明不得泄露受保密封数“${banned}”`)
    assert.ok(!serialized.includes(banned), `公开 JSON 说明不得泄露受保密封数“${banned}”`)
  }
  assert.ok(md.includes('东巷') && md.includes('3 封') && md.includes('留空·保密'))

  // 内部台账必须保留真值与原始原因，供内部复核。
  const ledger = buildPrivateLedger(decision, result.zoneDelivery, 'run-x')
  assert.equal(ledger.trueCounts.total, 4)
  assert.equal(ledger.trueCounts.zones['西院'], 1)
  assert.ok(JSON.stringify(ledger.withheld).includes('实投 1 封'), '台账保留留空真值原因')
}

// 2) 两人同时提交、顺序对调：结论必须完全一致（与请求顺序无关）。
{
  const delivery = { zones: { 东巷: 3, 西院: 1 }, total: 4, held: 0 }
  const a = decideBulletin({ period: 'p', delivery, allZones: ZONES, requests: [req('zone', '东巷', '片区'), req('total', undefined, '班长')], history: [] })
  const b = decideBulletin({ period: 'p', delivery, allZones: ZONES, requests: [req('total', undefined, '班长'), req('zone', '东巷', '片区')], history: [] })
  assert.equal(a.bulletinId, b.bulletinId, '决定指纹与请求顺序无关')
  assert.equal(a.total.publicValue, b.total.publicValue)
  assert.equal(zoneValue(a, '东巷'), zoneValue(b, '东巷'))
}

// 3) 跨期：含小区的一期合计必被同期规则扣下；再用不变量证明历次公报相减也算不出受保密确数。
{
  const first = decideBulletin({
    period: 'd1', delivery: { zones: { 东巷: 5, 西院: 2 }, total: 7, held: 0 },
    allZones: ZONES, requests: [req('zone', '东巷', '片区'), req('total', undefined, '班长')], history: [],
  })
  assert.equal(first.total.publicValue, null, '第一期含 2 封小区，合计留空')
  const history = [buildHistoryEntry(first)]

  const second = decideBulletin({
    period: 'd2', delivery: { zones: { 东巷: 6, 西院: 3 }, total: 9, held: 0 },
    allZones: ZONES, requests: [req('zone', '东巷', '片区'), req('zone', '西院', '西院片区'), req('total', undefined, '班长')], history,
  })
  // 西院第二期达到 3 封可公布；把两期所有对外形式收集起来。
  const allForms = [...history[0].releasedForms, ...releasedFormsOf('d2', second)]
  const lookup = new Map([
    [cellKey('d1', '东巷'), 5], [cellKey('d1', '西院'), 2],
    [cellKey('d2', '东巷'), 6], [cellKey('d2', '西院'), 3],
  ])
  // 不变量：任意两个已公布形式相减，都不会只剩“受保密小计数”格且数值 < 3。
  assert.equal(findSuppressedLeak(allForms, lookup), undefined, '历次公报相减不可反推受保密确数')
  // 直接核验检测器在构造出的攻击形式（合计−分区，差额=受保密的 2）下确实报警。
  const attack = [
    { period: 'd1', scope: 'total', coeff: { [cellKey('d1', '东巷')]: 1, [cellKey('d1', '西院')]: 1 } },
    { period: 'd1', scope: 'zone', zone: '东巷', coeff: { [cellKey('d1', '东巷')]: 1 } },
  ]
  const leak = findSuppressedLeak(attack, lookup)
  assert.ok(leak, '检测器应识别“合计−分区=2 封”的反推攻击')
  assert.deepEqual(leak.support, [cellKey('d1', '西院')])
  assert.equal(leak.value, 2)
  // 同期拦截规则因此把 d1 合计扣下，攻击者拿不到攻击所需的那个“合计”形式。
  assert.equal(first.total.released, false)
}

// 4) 各目的区都达到公开线且无历史时，合计才可以公布。
{
  const decision = decideBulletin({
    period: 'safe', delivery: { zones: { 东巷: 4, 中街: 5, 西院: 3 }, total: 12, held: 0 },
    allZones: ZONES, requests: [req('total', undefined, '班长')], history: [],
  })
  assert.equal(decision.total.publicValue, 12)
  assert.deepEqual(releasedFormsOf('safe', decision).map(f => f.scope).sort(), ['total', 'zone', 'zone', 'zone'])
}

// 5) 借位归原目的区 + 留桌另算：西院信借到东巷袋，实投仍记西院；装不下的不计实投。
{
  const items = [
    { id: 'PKE', name: '东巷袋', group: '插袋', values: { kind: '插袋', zone: '东巷', thickness: 100, occupied: 0, quantity: 0, priority: 0, split: '整批同袋' }, note: '' },
    { id: 'PKW', name: '西院袋', group: '插袋', values: { kind: '插袋', zone: '西院', thickness: 10, occupied: 0, quantity: 0, priority: 0, split: '整批同袋' }, note: '' },
    // 西院 4 封、每封 20mm：西院本袋只能放 0 封（10mm），允许借位后投东巷袋；仍归西院。
    { id: 'BW', name: '西院借位批', group: '信件批', values: { kind: '信件批', zone: '西院', quantity: 4, thickness: 20, occupied: 0, priority: 5, split: '允许拆分' }, note: '' },
  ]
  const result = evaluate(items, { clearance: 0, extra: 0, overflow: '允许标记借位', reserve: 0 })
  assert.equal(result.zoneDelivery.zones['西院'], 4, '借位信实投归原目的区西院')
  assert.ok(result.zoneDelivery.zones['东巷'] === undefined)
  // 留桌：制造一个装不下的批次，held 不计入 total。
  const tight = [
    { id: 'PK', name: '袋', group: '插袋', values: { kind: '插袋', zone: '东巷', thickness: 5, occupied: 0, quantity: 0, priority: 0, split: '整批同袋' }, note: '' },
    { id: 'BH', name: '东巷留桌批', group: '信件批', values: { kind: '信件批', zone: '东巷', quantity: 3, thickness: 10, occupied: 0, priority: 5, split: '整批同袋' }, note: '' },
  ]
  const r2 = evaluate(tight, { clearance: 0, extra: 0, overflow: '按本区归袋', reserve: 0 })
  assert.equal(r2.zoneDelivery.zones['东巷'], 0, '留桌件不计实投')
  assert.equal(r2.zoneDelivery.held, 3)
  assert.equal(r2.zoneDelivery.total, 0)
}

// 6) 原稿冻结：同稿重复冻结字节/摘要一致（下载失败重试仍取原稿）。
{
  const payload = { a: 2, b: [1, 2, 3] }
  const f1 = await freezeFile('a.json', 'application/json', payload)
  const f2 = await freezeFile('a.json', 'application/json', payload)
  assert.equal(f1.content, f2.content)
  assert.equal(f1.sha256, f2.sha256)
  assert.ok(/^[0-9a-f]{64}$/.test(f1.sha256), '页面路径使用 SHA-256')
}

console.log(`所有核验通过（公开线 k=${MIN_PUBLIC}）。`)
