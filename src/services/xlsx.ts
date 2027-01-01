import { crc32 } from '../protocols/checksum'
import { textEncoder } from '../wire'

/** Writes plain tables as an Excel file. Unlike CSV it carries column widths, so dates and frames can
 * be read right after opening, and text is never taken for a formula. */
const styles = ['plain', 'head', 'time', 'bad', 'lines', 'note'] as const
type Style = (typeof styles)[number]
export type Cell = string | number | { value: string | number; style: Style }
export interface Sheet {
  name: string
  /** One line above the titles that tells how to read the table. */
  note: string
  widths: number[]
  head: string[]
  count: number
  /** Called while writing, so a long table never exists as a whole. */
  row: (index: number) => Cell[]
  /** Columns that stay in view when scrolling to the right. */
  fixed: number
}

const BATCH = 500
// The first row has the note, the second one the titles.
const HEAD = 2
const LINE_HEIGHT = 15
const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const packages = 'http://schemas.openxmlformats.org/package/2006'
const declaration = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
// The order of the formats is the order of `styles`. Excel requires the first two fills.
const stylesXml = `${declaration}<styleSheet xmlns="${main}"><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd\\ hh:mm:ss.000"/></numFmts><fonts count="4"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font><font><sz val="11"/><color rgb="FFB3382C"/><name val="Calibri"/></font><font><sz val="11"/><color rgb="FF6F5F52"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFF6E7DA"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="6"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top"/></xf><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="left" vertical="top"/></xf><xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment vertical="top"/></xf><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf><xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment vertical="center"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`

// XML 1.0 has no way to write most control characters.
const xmlText = (text: string) =>
  text
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')

/** Chinese characters are twice as wide as digits. */
export const textWidth = (text: string) => [...text].reduce((n, c) => n + (c > '\u2e7f' ? 2 : 1), 0)

function column(index: number) {
  let name = ''
  for (let n = index + 1; n; n = Math.floor((n - 1) / 26))
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name
  return name
}

/** Days since the start of 1900 in local time, as Excel counts them. */
export function excelTime(ms: number): Cell {
  return { value: (ms - new Date(ms).getTimezoneOffset() * 60000) / 86400000 + 25569, style: 'time' }
}

async function* sheetXml({ note, widths, head, row, count, fixed }: Sheet, first: boolean) {
  const names = head.map((_, i) => column(i))
  const cell = (cell: Cell, i: number, row: number) => {
    const { value, style } = typeof cell === 'object' ? cell : ({ value: cell, style: 'plain' } as const)
    if (value === '') return ''
    const start = `<c r="${names[i]}${row}"${style === 'plain' ? '' : ` s="${styles.indexOf(style)}"`}`
    return typeof value === 'number'
      ? `${start}><v>${value}</v></c>`
      : `${start} t="inlineStr"><is><t xml:space="preserve">${xmlText(value)}</t></is></c>`
  }
  // Excel finds the height of several lines by itself, other programs may not.
  const linesIn = (cell: Cell, i: number) =>
    typeof cell === 'object' && cell.style === 'lines'
      ? String(cell.value)
          .split('\n')
          .reduce((n, line) => n + Math.max(1, Math.ceil(textWidth(line) / widths[i])), 0)
      : 1
  const line = (cells: Cell[], row: number) => {
    const lines = Math.max(...cells.map(linesIn))
    const height = lines > 1 ? ` ht="${lines * LINE_HEIGHT}"` : ''
    return `<row r="${row}"${height}>${cells.map((c, i) => cell(c, i, row)).join('')}</row>`
  }
  const pane = `<pane xSplit="${fixed}" ySplit="${HEAD}" topLeftCell="${column(fixed)}${HEAD + 1}" activePane="bottomRight" state="frozen"/>`
  const cols = head.map((_, i) => {
    const width = widths[Math.min(i, widths.length - 1)]
    return `<col min="${i + 1}" max="${i + 1}" width="${width}" customWidth="1"/>`
  })
  let text = `${declaration}<worksheet xmlns="${main}"><sheetViews><sheetView${first ? ' tabSelected="1"' : ''} workbookViewId="0">${pane}</sheetView></sheetViews><cols>${cols.join('')}</cols><sheetData>`
  text += line([{ value: note, style: 'note' }], 1)
  text += line(
    head.map((value) => ({ value, style: 'head' })),
    HEAD,
  )
  for (let i = 0; i < count; i++) {
    text += line(row(i), i + HEAD + 1)
    if ((i + 1) % BATCH) continue
    yield text
    text = ''
    // A long block would delay replies that arrive meanwhile and turn them into timeouts.
    await new Promise((done) => setTimeout(done))
  }
  yield `${text}</sheetData><autoFilter ref="A${HEAD}:${names.at(-1)}${count + HEAD}"/></worksheet>`
}

/** Little-endian numbers. Each digit is the size of one of them. */
function numbers(sizes: string, ...values: number[]) {
  const view = new DataView(new ArrayBuffer([...sizes].reduce((sum, size) => sum + Number(size), 0)))
  let at = 0
  values.forEach((value, i) => {
    if (sizes[i] === '2') view.setUint16(at, value, true)
    else view.setUint32(at, value, true)
    at += Number(sizes[i])
  })
  return view.buffer
}

type Part = [name: string, text: Iterable<string> | AsyncIterable<string>]
async function zip(parts: Part[], type: string) {
  const files: BlobPart[] = []
  const directory: BlobPart[] = []
  let offset = 0
  let length = 0
  for (const [path, text] of parts) {
    const { readable, writable } = new CompressionStream('deflate-raw')
    const packing = new Response(readable).blob()
    const writer = writable.getWriter()
    let crc = 0
    let size = 0
    for await (const block of text) {
      const data = textEncoder.encode(block)
      crc = crc32(data, crc)
      size += data.length
      await writer.write(data)
    }
    await writer.close()
    const packed = await packing
    const name = textEncoder.encode(path)
    // Version, flags, method, time, date, checksum, both sizes, lengths of the name and of extras.
    const info = [20, 0, 8, 0, 33, crc, packed.size, size, name.length, 0]
    files.push(numbers('42222244422', 0x04034b50, ...info), name, packed)
    directory.push(numbers('42222224442222244', 0x02014b50, 20, ...info, 0, 0, 0, 0, offset), name)
    offset += 30 + name.length + packed.size
    length += 46 + name.length
  }
  const count = parts.length
  const end = numbers('42222442', 0x06054b50, 0, 0, count, count, length, offset, 0)
  return new Blob([...files, ...directory, end], { type })
}

export function xlsx(sheets: Sheet[]) {
  const numbered = sheets.map((sheet, i) => ({ ...sheet, no: i + 1 }))
  const format = 'application/vnd.openxmlformats-officedocument.spreadsheetml'
  const relation = (id: string, type: string, target: string) =>
    `<Relationship Id="${id}" Type="${office}/${type}" Target="${target}"/>`
  const relations = (list: string[]) =>
    `${declaration}<Relationships xmlns="${packages}/relationships">${list.join('')}</Relationships>`
  const part = (name: string, type: string) =>
    `<Override PartName="${name}" ContentType="${format}.${type}+xml"/>`
  const contentTypes = [
    `${declaration}<Types xmlns="${packages}/content-types">`,
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
    '<Default Extension="xml" ContentType="application/xml"/>',
    part('/xl/workbook.xml', 'sheet.main'),
    part('/xl/styles.xml', 'styles'),
    ...numbered.map(({ no }) => part(`/xl/worksheets/sheet${no}.xml`, 'worksheet')),
    '</Types>',
  ]
  const workbook = [
    `${declaration}<workbook xmlns="${main}" xmlns:r="${office}"><sheets>`,
    ...numbered.map(({ name, no }) => `<sheet name="${xmlText(name)}" sheetId="${no}" r:id="rId${no}"/>`),
    '</sheets><definedNames>',
    // Excel keeps the filter range under this name as well.
    ...numbered.map(({ name, no, head, count }) => {
      const range = `'${xmlText(name)}'!$A$${HEAD}:$${column(head.length - 1)}$${count + HEAD}`
      return `<definedName name="_xlnm._FilterDatabase" localSheetId="${no - 1}" hidden="1">${range}</definedName>`
    }),
    '</definedNames></workbook>',
  ]
  return zip(
    [
      ['[Content_Types].xml', contentTypes],
      ['_rels/.rels', [relations([relation('rId1', 'officeDocument', 'xl/workbook.xml')])]],
      ['xl/workbook.xml', workbook],
      [
        'xl/_rels/workbook.xml.rels',
        [
          relations([
            ...numbered.map(({ no }) => relation(`rId${no}`, 'worksheet', `worksheets/sheet${no}.xml`)),
            relation(`rId${numbered.length + 1}`, 'styles', 'styles.xml'),
          ]),
        ],
      ],
      ['xl/styles.xml', [stylesXml]],
      ...numbered.map((sheet): Part => [
        `xl/worksheets/sheet${sheet.no}.xml`,
        sheetXml(sheet, sheet.no === 1),
      ]),
    ],
    `${format}.sheet`,
  )
}
