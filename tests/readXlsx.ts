import { crc32, inflateRawSync } from 'node:zlib'

/** Unpacks by the list at the end of the file, as spreadsheet programs do, and checks the sums. */
function unzip(file: Buffer) {
  const end = file.lastIndexOf('PK\x05\x06', undefined, 'latin1')
  const files = new Map<string, string>()
  let at = file.readUInt32LE(end + 16)
  for (let n = file.readUInt16LE(end + 10); n; n--) {
    if (file.readUInt32LE(at) !== 0x02014b50) throw Error('directory entry expected')
    const [sum, packed, size] = [16, 20, 24].map((i) => file.readUInt32LE(at + i))
    const [name, extra, comment] = [28, 30, 32].map((i) => file.readUInt16LE(at + i))
    const local = file.readUInt32LE(at + 42)
    if (file.readUInt32LE(local) !== 0x04034b50) throw Error('file header expected')
    const start = local + 30 + file.readUInt16LE(local + 26) + file.readUInt16LE(local + 28)
    const data = inflateRawSync(file.subarray(start, start + packed))
    if (data.length !== size || crc32(data) !== sum) throw Error('damaged content')
    files.set(file.toString('utf8', at + 46, at + 46 + name), data.toString('utf8'))
    at += 46 + name + extra + comment
  }
  return files
}

const plain = (xml: string) =>
  xml.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&amp;', '&')
export type Row = Record<string, string | number | undefined>
export interface Table {
  name: string
  /** The line above the titles. */
  note: string
  head: string[]
  /** Cells by column title. Empty cells are missing. */
  rows: Row[]
  xml: string
}

export function readXlsx(file: Buffer): Table[] {
  const files = unzip(file)
  const names = [...files.get('xl/workbook.xml')!.matchAll(/<sheet name="(.*?)"/g)].map((m) => plain(m[1]))
  return names.map((name, i) => {
    const xml = files.get(`xl/worksheets/sheet${i + 1}.xml`)!
    const lines = [...xml.matchAll(/<row r="(\d+)"[^>]*>(.*?)<\/row>/gs)].map((row, n) => {
      if (Number(row[1]) !== n + 1) throw Error('rows out of order')
      return new Map(
        [...row[2].matchAll(/<c r="([A-Z]+)(\d+)"[^>]*>(.*?)<\/c>/gs)].map(([, column, line, content]) => {
          if (line !== row[1]) throw Error('cell in a wrong row')
          const text = /<t [^>]*>(.*?)<\/t>/s.exec(content)
          return [column, text ? plain(text[1]) : Number(/<v>(.*)<\/v>/.exec(content)![1])]
        }),
      )
    })
    const head = [...lines[1]].map(([column, title]) => [column, String(title)] as const)
    return {
      name,
      note: String(lines[0].get('A')),
      head: head.map(([, title]) => title),
      rows: lines
        .slice(2)
        .map((cells) => Object.fromEntries(head.map(([column, title]) => [title, cells.get(column)]))),
      xml,
    }
  })
}

/** What Excel shows for a time cell in the format of the export. */
export const shownTime = (days: unknown) =>
  new Date(Math.round((Number(days) - 25569) * 86400000)).toISOString().replace('T', ' ').slice(0, 23)
