// The portable form of a person's Walrus blob list (FU-0186, ADR-0013 commitment 2): a versioned JSON document and a CSV table of the same
// rows, each with a reader, so a list exported here can be read by another tool and by this one again (the round trip is tested).
//
// Pure functions over plain data: no network, no storage, no clock (the caller passes the export time). The blobs are public chain data, so
// nothing secret is exported or accepted. Everything read back is untrusted: it is checked field by field and a bad row refuses the whole file,
// so a half-read list is never shown as complete. The format is published as `schemas/walrus-blob-list.schema.json`.

import type { OwnedBlob } from './query.js'

/** The `schema` member of the JSON document; the number is the format's version and changes only with a breaking change. */
export const BLOB_LIST_SCHEMA = 'meddleware.walrus-blob-list/1'

/** The CSV columns, in order: the same names as the JSON members. */
export const BLOB_LIST_COLUMNS = ['objectId', 'blobId', 'size', 'startEpoch', 'endEpoch', 'certified', 'deletable'] as const

/** The most rows a file may hold when read back (a person owns hundreds, not millions; the bound keeps a hostile file from filling memory). */
export const MAX_BLOB_LIST_ROWS = 100_000

/** The longest text a reader accepts, in UTF-16 units (about 10 MiB of rows). */
export const MAX_BLOB_LIST_TEXT = 10_000_000

/** The JSON document of an exported blob list. */
export type BlobListDocument = {
  /** Always {@link BLOB_LIST_SCHEMA}. */
  schema: typeof BLOB_LIST_SCHEMA
  /** The Walrus network the objects live on (`testnet` or `mainnet`), when the exporter knows it. */
  network?: string
  /** The Sui address that owned the blobs when the list was made, when the exporter knows it. */
  owner?: string
  /** When the list was exported, RFC 3339 in UTC. */
  exportedAt: string
  /** The blobs, in the order given. */
  blobs: OwnedBlob[]
}

/** What the exporter may add about where the list came from. */
export type BlobListContext = {
  /** The network name. */
  network?: string
  /** The owner's Sui address. */
  owner?: string
  /** The export time; the caller supplies it so this module reads no clock. */
  exportedAt: Date
}

/** A file that is not a blob list of this format; the message says which rule it broke and never repeats the file's content. */
export class BlobListFormatError extends Error {
  /** @param message What was wrong, in words a person can act on. */
  constructor(message: string) {
    super(message)
    this.name = 'BlobListFormatError'
  }
}

/** A Sui object id: `0x` and 64 lower-case hex digits. */
const OBJECT_ID = /^0x[0-9a-f]{64}$/
/** A Walrus blob id as the aggregator takes it: 32 bytes in unpadded base64url. */
const BLOB_ID = /^[A-Za-z0-9_-]{43}$/
/** A Sui address: the same shape as an object id. */
const ADDRESS = OBJECT_ID
/** A network name as this client spells it. */
const NETWORK = /^[a-z][a-z0-9-]{0,30}$/
/** RFC 3339 in UTC with a `Z`, as `Date.prototype.toISOString` writes it. */
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/

/** The document for a list of blobs. */
export function blobListDocument(blobs: readonly OwnedBlob[], ctx: BlobListContext): BlobListDocument {
  // Only the documented members are copied, so an object with extra fields cannot leak them into a file a person shares.
  const rows = blobs.map((b) => ({
    objectId: b.objectId,
    blobId: b.blobId,
    size: b.size,
    startEpoch: b.startEpoch,
    endEpoch: b.endEpoch,
    certified: b.certified,
    deletable: b.deletable,
  }))
  return {
    schema: BLOB_LIST_SCHEMA,
    ...(ctx.network ? { network: ctx.network } : {}),
    ...(ctx.owner ? { owner: ctx.owner } : {}),
    exportedAt: ctx.exportedAt.toISOString(),
    blobs: rows,
  }
}

/** The JSON text of a list: two-space indent, members in a fixed order, one trailing newline. */
export function blobListToJson(blobs: readonly OwnedBlob[], ctx: BlobListContext): string {
  return `${JSON.stringify(blobListDocument(blobs, ctx), null, 2)}\n`
}

/** The first characters a spreadsheet reads as a formula; a cell that starts with one gets a leading apostrophe on export (OWASP "CSV injection"). */
const FORMULA_START = /^[=+\-@\t\r]/

/** One CSV cell: formula-guarded, then quoted when it holds a comma, a quote or a line break (RFC 4180 section 2). */
function csvCell(value: string): string {
  // A blob id is base64url and can start with `-`, which a spreadsheet would run as a formula; the apostrophe is removed again on import.
  const safe = FORMULA_START.test(value) ? `'${value}` : value
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

/** The CSV text of a list: a header row, then one row per blob, lines ended by CRLF (RFC 4180), UTF-8 and no byte order mark. */
export function blobListToCsv(blobs: readonly OwnedBlob[]): string {
  const lines = [BLOB_LIST_COLUMNS.join(',')]
  for (const b of blobs) {
    lines.push(
      [b.objectId, b.blobId, String(b.size), String(b.startEpoch), String(b.endEpoch), String(b.certified), String(b.deletable)].map(csvCell).join(','),
    )
  }
  return `${lines.join('\r\n')}\r\n`
}

/** A non-negative whole number that is exact in JavaScript. */
function wholeNumber(v: unknown, what: string): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) throw new BlobListFormatError(`${what} must be a whole number of zero or more`)
  return v
}

/** A boolean. */
function bool(v: unknown, what: string): boolean {
  if (typeof v !== 'boolean') throw new BlobListFormatError(`${what} must be true or false`)
  return v
}

/** One blob, checked field by field; `where` names the row in the message. */
function blobFrom(v: unknown, where: string): OwnedBlob {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new BlobListFormatError(`${where} is not an object`)
  const o = v as Record<string, unknown>
  if (typeof o.objectId !== 'string' || !OBJECT_ID.test(o.objectId)) throw new BlobListFormatError(`${where}: objectId is not a Sui object id`)
  if (typeof o.blobId !== 'string' || !BLOB_ID.test(o.blobId)) throw new BlobListFormatError(`${where}: blobId is not a Walrus blob id`)
  const startEpoch = wholeNumber(o.startEpoch, `${where}: startEpoch`)
  const endEpoch = wholeNumber(o.endEpoch, `${where}: endEpoch`)
  if (endEpoch < startEpoch) throw new BlobListFormatError(`${where}: endEpoch is before startEpoch`)
  return {
    objectId: o.objectId,
    blobId: o.blobId,
    size: wholeNumber(o.size, `${where}: size`),
    startEpoch,
    endEpoch,
    certified: bool(o.certified, `${where}: certified`),
    deletable: bool(o.deletable, `${where}: deletable`),
  }
}

/** The result of reading a list: its blobs and what the file said about where it came from. */
export type ParsedBlobList = {
  /** The blobs, in file order. */
  blobs: OwnedBlob[]
  /** The network the file names, if it names one (CSV files never do). */
  network?: string
  /** The owner the file names, if it names one (CSV files never do). */
  owner?: string
  /** The export time the file names, if it names one (CSV files never do). */
  exportedAt?: string
}

/** Read a JSON blob list. Anything that is not this format, a newer version, or has a bad row throws {@link BlobListFormatError}. */
export function parseBlobListJson(text: string): ParsedBlobList {
  if (text.length > MAX_BLOB_LIST_TEXT) throw new BlobListFormatError('the file is larger than a blob list can be')
  let doc: unknown
  try {
    doc = JSON.parse(text)
  } catch {
    throw new BlobListFormatError('the file is not JSON')
  }
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) throw new BlobListFormatError('the file is not a blob list')
  const o = doc as Record<string, unknown>
  // A different schema string is refused, so a file of a later version is never half-understood.
  if (o.schema !== BLOB_LIST_SCHEMA) throw new BlobListFormatError(`the file is not ${BLOB_LIST_SCHEMA}`)
  if (!Array.isArray(o.blobs)) throw new BlobListFormatError('blobs must be a list')
  if (o.blobs.length > MAX_BLOB_LIST_ROWS) throw new BlobListFormatError('the list has too many blobs')
  const out: ParsedBlobList = { blobs: o.blobs.map((b, i) => blobFrom(b, `blob ${i + 1}`)) }
  if (o.network !== undefined) {
    if (typeof o.network !== 'string' || !NETWORK.test(o.network)) throw new BlobListFormatError('network is not a network name')
    out.network = o.network
  }
  if (o.owner !== undefined) {
    if (typeof o.owner !== 'string' || !ADDRESS.test(o.owner)) throw new BlobListFormatError('owner is not a Sui address')
    out.owner = o.owner
  }
  if (typeof o.exportedAt !== 'string' || !TIMESTAMP.test(o.exportedAt) || Number.isNaN(Date.parse(o.exportedAt))) {
    throw new BlobListFormatError('exportedAt is not a UTC time')
  }
  out.exportedAt = o.exportedAt
  return out
}

/** Split CSV text into rows of cells (RFC 4180: quoted cells, doubled quotes, CRLF or LF ends a row). A quote in the middle of an unquoted cell is refused. */
function csvRows(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  // Whether the cell being read started with a quote, so a later quote in an unquoted cell can be told from the closing one.
  let wasQuoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text.charAt(i)
    if (quoted) {
      if (c === '"') {
        if (text.charAt(i + 1) === '"') {
          cell += '"'
          i++
        } else {
          quoted = false
        }
      } else {
        cell += c
      }
    } else if (c === '"') {
      if (cell !== '' || wasQuoted) throw new BlobListFormatError('a quote in the middle of a cell')
      quoted = true
      wasQuoted = true
    } else if (c === ',') {
      row.push(cell)
      cell = ''
      wasQuoted = false
    } else if (c === '\r' || c === '\n') {
      if (c === '\r' && text.charAt(i + 1) === '\n') i++
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
      wasQuoted = false
      if (rows.length > MAX_BLOB_LIST_ROWS + 1) throw new BlobListFormatError('the list has too many blobs')
    } else {
      if (wasQuoted) throw new BlobListFormatError('text after a closing quote')
      cell += c
    }
  }
  if (quoted) throw new BlobListFormatError('a quoted cell is never closed')
  // A last row without a line end.
  if (cell !== '' || wasQuoted || row.length > 0) {
    row.push(cell)
    rows.push(row)
  }
  return rows
}

/** The text of a CSV cell as written by {@link blobListToCsv}: the formula-guard apostrophe is taken off again. */
function unguard(cell: string): string {
  return cell.startsWith("'") && FORMULA_START.test(cell.slice(1)) ? cell.slice(1) : cell
}

/** A whole number from CSV text: digits only, so `1e3`, ` 5`, `0x10` and `-1` are refused rather than guessed. */
function csvNumber(cell: string, what: string): number {
  if (!/^\d{1,16}$/.test(cell)) throw new BlobListFormatError(`${what} must be a whole number`)
  return Number(cell)
}

/** `true` or `false` from CSV text, nothing else. */
function csvBool(cell: string, what: string): boolean {
  if (cell !== 'true' && cell !== 'false') throw new BlobListFormatError(`${what} must be true or false`)
  return cell === 'true'
}

/** Read a CSV blob list written by {@link blobListToCsv}: the header must name the columns in order, every row must have them all. */
export function parseBlobListCsv(text: string): ParsedBlobList {
  if (text.length > MAX_BLOB_LIST_TEXT) throw new BlobListFormatError('the file is larger than a blob list can be')
  // A byte order mark (a spreadsheet may add one when it saves) is not part of the first column name.
  const rows = csvRows(text.startsWith('﻿') ? text.slice(1) : text)
  const header = rows[0]
  if (!header || header.join(',') !== BLOB_LIST_COLUMNS.join(',')) throw new BlobListFormatError(`the first row must be ${BLOB_LIST_COLUMNS.join(',')}`)
  const blobs = rows.slice(1).map((r, i): OwnedBlob => {
    const where = `row ${i + 2}`
    if (r.length !== BLOB_LIST_COLUMNS.length) throw new BlobListFormatError(`${where} has ${r.length} cells, not ${BLOB_LIST_COLUMNS.length}`)
    const [objectId = '', blobId = '', size = '', start = '', end = '', certified = '', deletable = ''] = r
    // Numbers and booleans are checked as text first, so the shared row check sees real values.
    return blobFrom(
      {
        objectId: unguard(objectId),
        blobId: unguard(blobId),
        size: csvNumber(size, `${where}: size`),
        startEpoch: csvNumber(start, `${where}: startEpoch`),
        endEpoch: csvNumber(end, `${where}: endEpoch`),
        certified: csvBool(certified, `${where}: certified`),
        deletable: csvBool(deletable, `${where}: deletable`),
      },
      where,
    )
  })
  return { blobs }
}
