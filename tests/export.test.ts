// Tests of the portable blob list (FU-0186): both formats round-trip, every refusal is exercised, a spreadsheet cannot run a blob id as a formula, and the published schema agrees with the code.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  BLOB_LIST_COLUMNS,
  BLOB_LIST_SCHEMA,
  BlobListFormatError,
  MAX_BLOB_LIST_ROWS,
  blobListDocument,
  blobListToCsv,
  blobListToJson,
  parseBlobListCsv,
  parseBlobListJson,
} from '../src/export.js'
import type { OwnedBlob } from '../src/query.js'

/** A valid blob; `over` changes members. */
const blob = (over: Partial<OwnedBlob> = {}): OwnedBlob => ({
  objectId: `0x${'ab'.repeat(32)}`,
  blobId: 'A'.repeat(43),
  size: 1234,
  startEpoch: 10,
  endEpoch: 50,
  certified: true,
  deletable: false,
  ...over,
})
/** The export context used throughout. */
const ctx = { network: 'testnet', owner: `0x${'01'.repeat(32)}`, exportedAt: new Date('2026-12-12T10:00:00.000Z') }
/** Whether `fn` throws a format error whose message contains `part`. */
const refuses = (fn: () => unknown, part: string): void => {
  expect(fn).toThrow(BlobListFormatError)
  expect(fn).toThrow(part)
}

describe('blob list export', () => {
  // JSON round trip, with the context and the fixed member order.
  it('round-trips through JSON', () => {
    const blobs = [blob(), blob({ blobId: '-'.repeat(43), size: 0, certified: false, deletable: true, endEpoch: 10 })]
    const text = blobListToJson(blobs, ctx)
    expect(text.endsWith('}\n')).toBe(true)
    expect(Object.keys(JSON.parse(text))).toEqual(['schema', 'network', 'owner', 'exportedAt', 'blobs'])
    const back = parseBlobListJson(text)
    expect(back.blobs).toEqual(blobs)
    expect(back).toMatchObject({ network: 'testnet', owner: ctx.owner, exportedAt: '2026-12-12T10:00:00.000Z' })
  })

  // Extra members of the input objects never reach the file.
  it('copies only the documented members', () => {
    const doc = blobListDocument([{ ...blob(), secret: 'x' } as OwnedBlob], { exportedAt: ctx.exportedAt })
    expect(JSON.stringify(doc)).not.toContain('secret')
    expect(doc).not.toHaveProperty('network')
  })

  // CSV round trip: header, CRLF, no byte order mark, and the formula guard is removed again.
  it('round-trips through CSV, guarding a blob id that starts like a formula', () => {
    const blobs = [blob(), blob({ blobId: `-${'B'.repeat(42)}` }), blob({ blobId: `_${'C'.repeat(42)}` })]
    const text = blobListToCsv(blobs)
    expect(text.startsWith(`${BLOB_LIST_COLUMNS.join(',')}\r\n`)).toBe(true)
    expect(text.charCodeAt(0)).not.toBe(0xfeff)
    expect(text).toContain(`,'-${'B'.repeat(42)},`)
    expect(parseBlobListCsv(text).blobs).toEqual(blobs)
    // A file saved by a spreadsheet may carry a byte order mark and LF line ends.
    expect(parseBlobListCsv(`﻿${text.replace(/\r\n/g, '\n')}`).blobs).toEqual(blobs)
  })

  // An empty list is a valid file in both forms.
  it('accepts an empty list', () => {
    expect(parseBlobListJson(blobListToJson([], ctx)).blobs).toEqual([])
    expect(parseBlobListCsv(blobListToCsv([])).blobs).toEqual([])
  })

  // Every JSON refusal.
  it('refuses a JSON file that is not exactly this format', () => {
    const good = JSON.parse(blobListToJson([blob()], ctx)) as Record<string, unknown>
    const text = (edit: (d: Record<string, unknown>) => void): string => {
      const d = structuredClone(good)
      edit(d)
      return JSON.stringify(d)
    }
    const row = (d: Record<string, unknown>): Record<string, unknown> => (d.blobs as Record<string, unknown>[])[0] as Record<string, unknown>
    refuses(() => parseBlobListJson('{'), 'not JSON')
    refuses(() => parseBlobListJson('[]'), 'not a blob list')
    refuses(() => parseBlobListJson(text((d) => (d.schema = 'meddleware.walrus-blob-list/2'))), BLOB_LIST_SCHEMA)
    refuses(() => parseBlobListJson(text((d) => (d.blobs = {}))), 'blobs must be a list')
    refuses(() => parseBlobListJson(text((d) => (d.network = 'Test Net'))), 'network')
    refuses(() => parseBlobListJson(text((d) => (d.owner = '0x12'))), 'owner')
    refuses(() => parseBlobListJson(text((d) => (d.exportedAt = '2026-12-12'))), 'exportedAt')
    refuses(() => parseBlobListJson(text((d) => delete d.exportedAt)), 'exportedAt')
    refuses(() => parseBlobListJson(text((d) => (row(d).objectId = '0xABC'))), 'blob 1: objectId')
    refuses(() => parseBlobListJson(text((d) => (row(d).blobId = 'short'))), 'blob 1: blobId')
    refuses(() => parseBlobListJson(text((d) => (row(d).size = -1))), 'blob 1: size')
    refuses(() => parseBlobListJson(text((d) => (row(d).size = 1.5))), 'blob 1: size')
    refuses(() => parseBlobListJson(text((d) => (row(d).size = '5'))), 'blob 1: size')
    refuses(() => parseBlobListJson(text((d) => (row(d).startEpoch = 99))), 'before startEpoch')
    refuses(() => parseBlobListJson(text((d) => (row(d).certified = 'yes'))), 'certified')
    refuses(() => parseBlobListJson(text((d) => (d.blobs = [1]))), 'blob 1 is not an object')
    refuses(() => parseBlobListJson(' '.repeat(10_000_001)), 'larger')
    refuses(() => parseBlobListJson(text((d) => (d.blobs = new Array(MAX_BLOB_LIST_ROWS + 1).fill(null)))), 'too many')
  })

  // Every CSV refusal.
  it('refuses a CSV file that is not exactly this format', () => {
    const good = blobListToCsv([blob()])
    const lines = good.split('\r\n')
    const withRow = (cells: string[]): string => `${lines[0]}\r\n${cells.join(',')}\r\n`
    const ok = ['0x' + 'ab'.repeat(32), 'A'.repeat(43), '1', '2', '3', 'true', 'false']
    const with1 = (i: number, v: string): string => withRow(ok.map((c, j) => (j === i ? v : c)))
    refuses(() => parseBlobListCsv(''), 'first row')
    refuses(() => parseBlobListCsv('objectId,blobId\r\n'), 'first row')
    refuses(() => parseBlobListCsv(withRow(ok.slice(0, 6))), 'has 6 cells')
    refuses(() => parseBlobListCsv(with1(2, '1e3')), 'size must be a whole number')
    refuses(() => parseBlobListCsv(with1(2, '-1')), 'size must be a whole number')
    refuses(() => parseBlobListCsv(with1(2, ' 5')), 'size must be a whole number')
    refuses(() => parseBlobListCsv(with1(5, 'True')), 'certified must be true or false')
    refuses(() => parseBlobListCsv(with1(0, 'nope')), 'objectId')
    refuses(() => parseBlobListCsv(with1(3, '9')), 'before startEpoch')
    refuses(() => parseBlobListCsv(`${lines[0]}\r\n"a"b,x\r\n`), 'after a closing quote')
    refuses(() => parseBlobListCsv(`${lines[0]}\r\nab"c,x\r\n`), 'quote in the middle')
    refuses(() => parseBlobListCsv(`${lines[0]}\r\n"unclosed`), 'never closed')
  })

  // The CSV reader follows RFC 4180 for quoted cells even though the writer never needs them for these columns.
  it('reads a quoted cell and a last row with no line end', () => {
    const text = `${BLOB_LIST_COLUMNS.join(',')}\r\n"0x${'ab'.repeat(32)}",${'A'.repeat(43)},1,2,3,true,false`
    expect(parseBlobListCsv(text).blobs).toEqual([blob({ size: 1, startEpoch: 2, endEpoch: 3 })])
  })

  // The published schema names exactly the members the code writes and requires the same ones.
  it('is described by the published schema', () => {
    const schema = JSON.parse(readFileSync(new URL('../schemas/walrus-blob-list.schema.json', import.meta.url), 'utf8')) as {
      required: string[]
      properties: { schema: { const: string }; blobs: { items: { required: string[]; properties: Record<string, unknown> } } }
    }
    const doc = JSON.parse(blobListToJson([blob()], ctx)) as Record<string, unknown>
    expect(schema.properties.schema.const).toBe(BLOB_LIST_SCHEMA)
    expect(Object.keys(doc).sort()).toEqual(Object.keys(schema.properties).sort())
    expect(schema.required.sort()).toEqual(['blobs', 'exportedAt', 'schema'])
    expect(schema.properties.blobs.items.required).toEqual([...BLOB_LIST_COLUMNS])
    expect(Object.keys(schema.properties.blobs.items.properties)).toEqual([...BLOB_LIST_COLUMNS])
  })
})
