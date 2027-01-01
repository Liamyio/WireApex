import { useState } from 'react'
import { Play, Plus, Square } from 'lucide-react'
import { tip, why } from '../tips'
import { FileButton, Modal, saveFile, session, useLocal, useSession } from '../common'
import { compileRule, MAX_RULES, type ReplyRule } from '../../protocols/autoReply'
import { connected } from '../../services/session'
import { errorMessage } from '../../services/store'
import { newId, parseProfile, profileText, readRules } from '../../services/profiles'
import { checksumNote, CommandFields, MatchFields, modeText } from './CommandFields'
import { RowTools } from './RowTools'

const blank = (): ReplyRule => ({
  id: newId(),
  on: true,
  name: '',
  format: 'text',
  mode: 'equal',
  match: '',
  matchCrc: false,
  reply: { format: 'text', input: '', eol: 'crlf', crc: 'none' },
  delay: 0,
})

function Editor({ rule, save, close }: { rule: ReplyRule; save: (r: ReplyRule) => void; close: () => void }) {
  const [edit, setEdit] = useState(rule)
  const [wait, setWait] = useState(String(rule.delay))
  const [error, setError] = useState('')
  const patch = (v: Partial<ReplyRule>) => {
    setError('')
    setEdit((old) => ({ ...old, ...v }))
  }
  const reply = (v: Partial<ReplyRule['reply']>) => {
    setError('')
    setEdit((old) => ({ ...old, reply: { ...old.reply, ...v } }))
  }
  return (
    <Modal title={rule.match ? '编辑规则' : '添加规则'} close={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          try {
            const next = { ...edit, name: edit.name.trim(), delay: Number(wait || NaN) }
            compileRule(next, session.state.read().encoding)
            save(next)
            close()
          } catch (err) {
            setError(errorMessage(err))
          }
        }}
      >
        <label className="field">
          名称（可不填）
          <input
            aria-label="规则名称"
            maxLength={32}
            value={edit.name}
            onChange={(e) => patch({ name: e.target.value })}
          />
        </label>
        <MatchFields
          word="收到"
          value={edit}
          set={patch}
          placeholder={{ text: 'PING', hex: '01 03 00 ?? 00 01' }}
        />
        {edit.format === 'hex' ? (
          <>
            <label className="check" {...tip('reply.crc')}>
              <input
                type="checkbox"
                checked={edit.matchCrc}
                onChange={(e) => patch({ matchCrc: e.target.checked })}
              />
              要求末尾 CRC16 正确（上面不用填 CRC）
            </label>
            <p className="hint">?? 代表任意一个字节。</p>
          </>
        ) : (
          <p className="hint">行尾的换行不参与匹配。</p>
        )}
        <CommandFields
          word="回复"
          value={edit.reply}
          set={reply}
          placeholder={{ text: 'PONG', hex: '01 03 02 00 2A' }}
        />
        <label className="field">
          延时 (ms)
          <input
            aria-label="回复延时"
            inputMode="numeric"
            value={wait}
            onChange={(e) => {
              setError('')
              setWait(e.target.value)
            }}
          />
        </label>
        {error && <p className="hint danger">{error}</p>}
        <div className="modal-buttons">
          <button type="submit" className="btn primary" {...tip('reply.save')}>
            保存规则
          </button>
        </div>
      </form>
    </Modal>
  )
}

export function AutoReply({ close }: { close: () => void }) {
  const s = useSession()
  const [stored, setRules] = useLocal<ReplyRule[]>('replies', [])
  const rules = Array.isArray(stored)
    ? stored.filter((r) => typeof r?.match === 'string' && typeof r.reply?.input === 'string')
    : []
  const [editing, setEditing] = useState<ReplyRule | null>(null)
  const [error, setError] = useState('')
  const running = s.job === 'reply'
  const blocked = '应答正在运行，请先停止'
  return (
    <Modal title="自动应答" className="wide" close={close}>
      <p>收到符合条件的内容时，自动发出对应的回复。从上到下只用第一条符合的规则。运行时不能手动发送。</p>
      {rules.length ? (
        <ul className="rule-list">
          {rules.map((r) => (
            <li key={r.id} className={r.on ? '' : 'is-off'}>
              <input
                type="checkbox"
                aria-label={`启用 ${r.name || r.match}`}
                checked={r.on}
                disabled={running}
                {...tip('reply.on', blocked)}
                onChange={() => setRules(rules.map((x) => (x === r ? { ...r, on: !r.on } : x)))}
              />
              <div>
                {r.name && <b>{r.name}</b>}
                <span>
                  收到{modeText[r.mode]} <code>{r.match}</code>
                  {r.matchCrc && r.format === 'hex' && ' + CRC'}
                </span>
                <span>
                  回复 <code>{r.reply.input}</code>
                  {checksumNote(r.reply)}
                  {r.delay > 0 && ` · 延时 ${r.delay} ms`}
                </span>
              </div>
              {running ? (
                <span className="mono accent">{s.replied[r.id] ?? 0} 次</span>
              ) : (
                <RowTools
                  list={rules}
                  item={r}
                  name={r.name || r.match}
                  tips={{ up: 'reply.up', down: 'reply.down', edit: 'reply.edit', delete: 'reply.delete' }}
                  set={setRules}
                  edit={() => setEditing(r)}
                />
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="hint">还没有规则。例如收到 PING 时回复 PONG。</p>
      )}
      <div className="row">
        <button
          type="button"
          className="btn small"
          disabled={running || rules.length >= MAX_RULES}
          {...tip('reply.add', running ? blocked : `最多 ${MAX_RULES} 条规则`)}
          onClick={() => setEditing(blank())}
        >
          <Plus size={15} />
          添加规则
        </button>
        <FileButton
          label="导入"
          tip="reply.import"
          why={blocked}
          disabled={running}
          onText={(text) => {
            try {
              const added = readRules(parseProfile('auto-reply', text))
              if (rules.length + added.length > MAX_RULES) throw Error(`最多 ${MAX_RULES} 条规则`)
              setRules([...rules, ...added])
              setError('')
            } catch (err) {
              setError(errorMessage(err))
            }
          }}
        />
        <button
          type="button"
          className="subtle-link"
          disabled={!rules.length}
          {...tip('reply.export', '还没有规则')}
          onClick={() => saveFile('自动应答.json', profileText('auto-reply', rules))}
        >
          导出
        </button>
      </div>
      {error && <p className="hint danger">{error}</p>}
      <div className="row spread action-line">
        <p className="hint">
          {connected(s) ? '规则保存在本机。断开后会停止，不会自动重新开启。' : '请先连接设备。'}
        </p>
        <button
          type="button"
          className={`btn ${running ? 'stop' : 'primary'}`}
          disabled={!running && (!connected(s) || !!s.job || !rules.some((r) => r.on))}
          {...tip(running ? 'reply.stop' : 'reply.start', why(s) ?? '先添加并勾选至少一条规则')}
          onClick={() => {
            if (running) return session.stop()
            close()
            void session.autoReply(rules)
          }}
        >
          {running ? <Square size={15} /> : <Play size={15} />}
          {running ? '停止应答' : '开启应答'}
        </button>
      </div>
      {editing && (
        <Editor
          rule={editing}
          close={() => setEditing(null)}
          save={(next) =>
            setRules(
              rules.some((r) => r.id === next.id)
                ? rules.map((r) => (r.id === next.id ? next : r))
                : [...rules, next],
            )
          }
        />
      )}
    </Modal>
  )
}
