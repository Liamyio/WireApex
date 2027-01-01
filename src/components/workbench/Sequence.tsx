import { useState } from 'react'
import { Play, Plus, Square } from 'lucide-react'
import { compileStep, MAX_STEPS, type Step } from '../../protocols/sequence'
import { newId, parseProfile, profileText, readSteps } from '../../services/profiles'
import { connected } from '../../services/session'
import { errorMessage } from '../../services/store'
import { FileButton, Modal, saveFile, session, useLocal, useSession } from '../common'
import { tip, why } from '../tips'
import { checksumNote, CommandFields, MatchFields, modeText } from './CommandFields'
import { RowTools } from './RowTools'

const step = (input = ''): Step => ({
  id: newId(),
  on: true,
  command: { format: 'text', input, eol: 'crlf', crc: 'none' },
  format: 'text',
  mode: 'contains',
  match: 'OK',
  wait: 3000,
})

function Editor({
  value,
  adding,
  room,
  save,
  close,
}: {
  value: Step
  adding: boolean
  /** How many more steps fit. */
  room: number
  save: (steps: Step[]) => void
  close: () => void
}) {
  const [edit, setEdit] = useState(value)
  const [wait, setWait] = useState(String(value.wait))
  const [error, setError] = useState('')
  const patch = (v: Partial<Step>) => {
    setError('')
    setEdit((old) => ({ ...old, ...v }))
  }
  const waiting = edit.match.trim() ? '最多等 (ms)' : '停多久 (ms)'
  return (
    <Modal title={adding ? '添加指令' : '编辑指令'} close={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          try {
            const { command } = edit
            const lines = adding ? command.input.split(/\r\n|\r|\n/).filter((line) => line.trim()) : []
            const steps = (lines.length ? lines : [command.input]).map((input, i) => ({
              ...edit,
              id: i ? newId() : edit.id,
              command: { ...command, input },
              wait: Number(wait.trim() || NaN),
            }))
            steps.forEach((next) => compileStep(next, session.state.read().encoding))
            if (adding && steps.length > room) throw Error(`最多 ${MAX_STEPS} 条指令`)
            save(steps)
            close()
          } catch (err) {
            setError(errorMessage(err))
          }
        }}
      >
        <CommandFields
          word="指令"
          value={edit.command}
          set={(v) => {
            setError('')
            setEdit((old) => ({ ...old, command: { ...old.command, ...v } }))
          }}
          placeholder={{ text: 'AT', hex: '01 03 00 00 00 02' }}
          several={adding}
        />
        {adding && <p className="hint">可以一次填多行，每行算一条指令。</p>}
        <MatchFields
          word="等到"
          value={edit}
          set={patch}
          placeholder={{ text: '不填就不等回复', hex: '不填就不等回复' }}
        />
        <label className="field">
          {waiting}
          <input
            aria-label="等待时间"
            inputMode="numeric"
            value={wait}
            onChange={(e) => {
              setError('')
              setWait(e.target.value)
            }}
          />
        </label>
        <p className="hint">
          {edit.match.trim()
            ? '收到这个回复就马上发下一条，超过时间还没收到就停下。'
            : '不等回复，停这么久就发下一条。'}
        </p>
        {error && <p className="hint danger">{error}</p>}
        <div className="modal-buttons">
          <button type="submit" className="btn primary" {...tip('step.save')}>
            保存指令
          </button>
        </div>
      </form>
    </Modal>
  )
}

export function Sequence({ close }: { close: () => void }) {
  const s = useSession()
  const [stored, setStored] = useLocal<Step[]>('steps', [])
  const steps = Array.isArray(stored)
    ? stored.filter((v) => typeof v?.match === 'string' && typeof v.command?.input === 'string')
    : []
  const [editing, setEditing] = useState<{ step: Step; adding: boolean } | null>(null)
  const [error, setError] = useState('')
  const running = s.job === 'steps'
  const blocked = '正在依次发送，请先停止'
  const { sequence } = s
  const current = running ? steps.filter((v) => v.on)[(sequence?.at ?? 1) - 1]?.id : undefined
  const setSteps = (next: Step[]) => {
    // The results belong to the list that was sent.
    session.state.patch({ sequence: null })
    setStored(next)
    setError('')
  }
  const result = (id: string) => {
    const found = sequence?.results[id]
    if (found)
      return found.ok ? (
        <span className="reply-ok">{found.ms} ms 收到</span>
      ) : (
        <span className="danger">没等到</span>
      )
    return id === current ? <span className="accent">正在进行</span> : null
  }
  return (
    <Modal title="顺序发送" className="wide" close={close}>
      <p>从上到下依次发送。收到指定的回复才发下一条，等不到就停下。运行时不能手动发送。</p>
      {steps.length ? (
        <ul className="rule-list">
          {steps.map((v, i) => (
            <li key={v.id} className={v.on ? '' : 'is-off'}>
              <input
                type="checkbox"
                aria-label={`启用 ${v.command.input}`}
                checked={v.on}
                disabled={running}
                {...tip('step.on', blocked)}
                onChange={() => setSteps(steps.map((x) => (x === v ? { ...v, on: !v.on } : x)))}
              />
              <b className="mono">{i + 1}</b>
              <div>
                <span>
                  <code>{v.command.input}</code>
                  {checksumNote(v.command)}
                </span>
                <span>
                  {v.match.trim() ? (
                    <>
                      等到{modeText[v.mode]} <code>{v.match}</code>，最多 {v.wait} ms
                    </>
                  ) : (
                    `不等回复，停 ${v.wait} ms`
                  )}
                </span>
                {result(v.id)}
              </div>
              {!running && (
                <RowTools
                  list={steps}
                  item={v}
                  name={v.command.input}
                  tips={{ up: 'step.up', down: 'step.down', edit: 'step.edit', delete: 'step.delete' }}
                  set={setSteps}
                  edit={() => setEditing({ step: v, adding: false })}
                />
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="hint">还没有指令。例如先发 AT，等到 OK 再发 AT+GMR。</p>
      )}
      <div className="row">
        <button
          type="button"
          className="btn small"
          disabled={running || steps.length >= MAX_STEPS}
          {...tip('step.add', running ? blocked : `最多 ${MAX_STEPS} 条指令`)}
          onClick={() => {
            // Usually the next one waits for the same reply.
            const last = steps.at(-1)
            setEditing({
              adding: true,
              step: last
                ? { ...last, id: newId(), on: true, command: { ...last.command, input: '' } }
                : step(),
            })
          }}
        >
          <Plus size={15} />
          添加指令
        </button>
        <FileButton
          label="导入"
          tip="step.import"
          why={blocked}
          disabled={running}
          onText={(text) => {
            try {
              setSteps(readSteps(parseProfile('sequence', text)))
            } catch (err) {
              setError(errorMessage(err))
            }
          }}
        />
        <button
          type="button"
          className="subtle-link"
          disabled={!steps.length}
          {...tip('step.export', '还没有指令')}
          onClick={() => saveFile('顺序发送.json', profileText('sequence', steps))}
        >
          导出
        </button>
        {!steps.length && s.config.kind === 'mock' && (
          <button
            type="button"
            className="subtle-link"
            {...tip('step.example')}
            onClick={() => setSteps([step('AT'), step('AT+VER?')])}
          >
            填入模拟设备示例
          </button>
        )}
      </div>
      {error && <p className="hint danger">{error}</p>}
      <div className="row spread action-line">
        <p className="hint">
          {connected(s) ? '指令保存在本机。断开后会停止，不会自动继续。' : '请先连接设备。'}
        </p>
        <button
          type="button"
          className={`btn ${running ? 'stop' : 'primary'}`}
          disabled={!running && (!connected(s) || !!s.job || !steps.some((v) => v.on))}
          {...tip(running ? 'step.stop' : 'step.start', why(s) ?? '先添加并勾选至少一条指令')}
          onClick={() => {
            if (running) return session.stop()
            close()
            void session.sequence(steps)
          }}
        >
          {running ? <Square size={15} /> : <Play size={15} />}
          {running ? '停止发送' : '开始发送'}
        </button>
      </div>
      {editing && (
        <Editor
          value={editing.step}
          adding={editing.adding}
          room={MAX_STEPS - steps.length}
          close={() => setEditing(null)}
          save={(next) =>
            setSteps(
              editing.adding ? [...steps, ...next] : steps.map((v) => (v.id === next[0].id ? next[0] : v)),
            )
          }
        />
      )}
    </Modal>
  )
}
