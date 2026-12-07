import type { Item } from '../core/types.ts'

/**
 * 今晚（班末公报对应班次）实际签发的配载输入。
 * 与演示种子 seedRecords 分开维护：本晚只投出东巷 3 封、西院 1 封，中街无出班。
 * 借位信件按原目的区归账（见 analysis 的 zoneDelivery），留置件不计实投。
 */
const batch = (id: string, name: string, zone: string, quantity: number, thickness: number, priority: number, split: string): Item => ({
  id,
  name,
  group: '信件批',
  values: { kind: '信件批', zone, quantity, thickness, occupied: 0, priority, split },
  note: '',
})

const pocket = (id: string, name: string, zone: string, thickness: number, occupied: number): Item => ({
  id,
  name,
  group: '插袋',
  values: { kind: '插袋', zone, quantity: 0, thickness, occupied, priority: 0, split: '整批同袋' },
  note: '',
})

export const tonightPeriod = '2026-12-07'

export const tonightRecords: Item[] = [
  pocket('PK-E1', '东巷一号插袋', '东巷', 100, 16),
  pocket('PK-M1', '中街一号插袋', '中街', 120, 26),
  pocket('PK-M2', '中街二号插袋', '中街', 75, 10),
  pocket('PK-W1', '西院一号插袋', '西院', 89, 12),
  // 东巷三封：同厚、可逐封归袋，全部实投到东巷本区插袋。
  batch('B-E1', '东巷晚班三封', '东巷', 3, 6, 9, '允许拆分'),
  // 西院一封：实投到西院本区插袋。
  batch('B-W1', '西院晚班一封', '西院', 1, 7, 8, '允许拆分'),
]
