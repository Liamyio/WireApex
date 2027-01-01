import type { MatchMode } from '../../protocols/autoReply'
import { checksumOf } from '../../protocols/checksum'
import type { Checksum, Command, Eol, Format } from '../../protocols/raw'
import { Select } from '../common'

export const formats = [
  ['text', '文本'],
  ['hex', 'HEX'],
] as const
export const endings = [
  ['none', '无换行'],
  ['crlf', 'CRLF'],
  ['lf', 'LF'],
  ['cr', 'CR'],
] as const
const checksums: [Checksum, string][] = [
  ['none', '不加校验'],
  ['crc16', 'CRC16 校验'],
  ['sum', '累加和校验'],
  ['xor', '异或校验'],
  ['crc8', 'CRC8 校验'],
  ['crc32', 'CRC32 校验'],
]
/** What a list says about the checksum of a command. */
export function checksumNote(command: Command) {
  const kind = checksumOf(command)
  return kind === 'none' ? '' : ` + ${checksums.find(([key]) => key === kind)?.[1]}`
}

export function ChecksumSelect({
  label,
  value,
  set,
  ...rest
}: {
  label: string
  value: Command
  set: (change: Pick<Command, 'crc'>) => void
  disabled?: boolean
  why?: string
  className?: string
}) {
  return (
    <Select
      label={label}
      tip="checksum"
      value={checksumOf(value)}
      options={checksums}
      onChange={(crc) => set({ crc: crc as Checksum })}
      {...rest}
    />
  )
}

/** Everything about one command to send. `word` names it in front of each label. */
export function CommandFields({
  word,
  value,
  set,
  placeholder,
  several,
}: {
  word: string
  value: Command
  set: (change: Partial<Command>) => void
  placeholder: Record<Format, string>
  /** One command per line. */
  several?: boolean
}) {
  const content = {
    className: 'mono',
    'aria-label': `${word}内容`,
    autoComplete: 'off',
    spellCheck: false,
    value: value.input,
    placeholder: placeholder[value.format],
  }
  return (
    <>
      <div className="form-row fit">
        <label className="field">
          {word}的格式
          <Select
            label={`${word}的格式`}
            tip="send.format"
            value={value.format}
            options={formats}
            onChange={(v) => set({ format: v as Format })}
          />
        </label>
        {value.format === 'text' && (
          <label className="field">
            {word}行尾
            <Select
              label={`${word}行尾`}
              tip="send.eol"
              value={value.eol}
              options={endings}
              onChange={(v) => set({ eol: v as Eol })}
            />
          </label>
        )}
        <label className="field">
          {word}校验
          <ChecksumSelect label={`${word}校验`} value={value} set={set} />
        </label>
      </div>
      <label className="field">
        {word}
        {several ? (
          <textarea {...content} rows={4} onChange={(e) => set({ input: e.target.value })} />
        ) : (
          <input {...content} onChange={(e) => set({ input: e.target.value })} />
        )}
      </label>
    </>
  )
}

const modes = [
  ['equal', '完全相同'],
  ['start', '开头是'],
  ['contains', '包含'],
] as const
export const modeText = Object.fromEntries(modes) as Record<MatchMode, string>
interface Expected {
  format: Format
  mode: MatchMode
  match: string
}
/** What must arrive. `word` names it in front of each label. */
export function MatchFields({
  word,
  value,
  set,
  placeholder,
}: {
  word: string
  value: Expected
  set: (change: Partial<Expected>) => void
  placeholder: Record<Format, string>
}) {
  return (
    <>
      <div className="form-row">
        <label className="field">
          {word}的格式
          <Select
            label={`${word}的格式`}
            tip="reply.format"
            value={value.format}
            options={formats}
            onChange={(v) => set({ format: v as Format })}
          />
        </label>
        <label className="field">
          匹配方式
          <Select
            label="匹配方式"
            tip="reply.mode"
            value={value.mode}
            options={modes}
            onChange={(v) => set({ mode: v as MatchMode })}
          />
        </label>
      </div>
      <label className="field">
        {word}
        <input
          className="mono"
          aria-label="匹配内容"
          autoComplete="off"
          spellCheck={false}
          value={value.match}
          placeholder={placeholder[value.format]}
          onChange={(e) => set({ match: e.target.value })}
        />
      </label>
    </>
  )
}
