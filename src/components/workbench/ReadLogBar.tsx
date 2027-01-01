import { useState } from 'react'
import { FileDown } from 'lucide-react'
import { NEARLY_FULL, readsXlsx } from '../../services/readLog'
import { fullTime } from '../../services/recorder'
import { errorMessage } from '../../services/store'
import { tip } from '../tips'
import { Modal, saveFile, session, useStore } from '../common'

export function ReadLogBar() {
  const { count, dropped, used } = useStore(session.reads.state)
  const [busy, setBusy] = useState(false)
  const [asking, setAsking] = useState(false)
  if (!count) return null
  const save = async () => {
    setBusy(true)
    try {
      const records = session.reads.all()
      const file = await readsXlsx(records)
      const now = fullTime(Date.now()).slice(0, 19).replace(/[-:]/g, '').replace(' ', '-')
      saveFile(`读取记录-${now}.xlsx`, file, file.type)
      session.reads.exported(records)
    } catch (err) {
      session.notify(errorMessage(err), true)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="read-log">
      <span>
        读取记录 <b>{count}</b> 条
        {dropped > 0 ? (
          <span className="danger"> · 已存满，最早的 {dropped} 条已删除</span>
        ) : used >= NEARLY_FULL ? (
          <span className="danger"> · 快满了，存满后会从最早的开始删除，请先导出</span>
        ) : (
          <span className="muted"> · 刷新或关闭页面后会清空</span>
        )}
      </span>
      <button
        className="btn small"
        disabled={busy}
        {...tip('reads.export', '正在生成文件')}
        onClick={() => void save()}
      >
        <FileDown size={15} />
        {busy ? '正在导出…' : '导出表格'}
      </button>
      <button className="subtle-link" {...tip('reads.clear')} onClick={() => setAsking(true)}>
        清空记录
      </button>
      {asking && (
        <Modal title="清空读取记录" close={() => setAsking(false)}>
          <p>将删除 {count} 条读取记录，不能恢复。需要保留的话请先导出。</p>
          <div className="modal-buttons">
            <button
              className="btn stop"
              onClick={() => {
                session.reads.clear()
                setAsking(false)
              }}
            >
              确认清空
            </button>
          </div>
        </Modal>
      )}
    </div>
  )
}
