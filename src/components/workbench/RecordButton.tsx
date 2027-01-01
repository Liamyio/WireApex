import { useState } from 'react'
import { FolderDown, Save } from 'lucide-react'
import { recorderAvailable, type RecordFormat } from '../../services/recorder'
import { errorMessage } from '../../services/store'
import { tip } from '../tips'
import { displayBytes, IconButton, Modal, Segmented, session, timestamp, useStore } from '../common'

export function RecordButton() {
  const { active } = useStore(session.recorder.state)
  const [open, setOpen] = useState(false)
  const [format, setFormat] = useState<RecordFormat>('text')
  const available = recorderAvailable()
  return (
    <>
      <IconButton
        label={active ? '停止存文件' : '持续存文件'}
        tip={active ? 'record.stop' : 'record'}
        aria-pressed={active}
        onClick={() => (active ? void session.recorder.stop() : setOpen(true))}
      >
        <FolderDown />
      </IconButton>
      {open && (
        <Modal title="持续存文件" close={() => setOpen(false)}>
          <p>
            从现在起把终端的全部记录存进你选的文件夹，不受 2,000
            条限制，适合长时间测试。断线重连和清屏都不影响，直到你点停止。
          </p>
          <Segmented<RecordFormat>
            label="保存内容"
            tips={{ text: 'record.text', hex: 'record.hex', both: 'record.both' }}
            value={format}
            onChange={setFormat}
            options={[
              ['text', '文本'],
              ['hex', 'HEX'],
              ['both', '两者都存'],
            ]}
          />
          <p className="hint">
            每满 16 MB
            换一个新文件。数据隔几秒到几分钟写入一次，停止时会全部写完。命令行里按下的键不会存，但设备显示出来的内容会存。
          </p>
          {!available && (
            <p className="hint danger">此浏览器不能直接写入文件夹，请使用桌面 Chrome 或 Edge。</p>
          )}
          <div className="modal-buttons">
            <button
              className="btn primary"
              disabled={!available}
              {...tip('record.start', '这个浏览器不能直接写文件夹')}
              onClick={() => {
                session.recorder
                  .start(format)
                  .then(() => setOpen(false))
                  .catch((err) => session.notify(errorMessage(err), true))
              }}
            >
              <Save size={16} />
              选择文件夹并开始
            </button>
          </div>
        </Modal>
      )}
    </>
  )
}
export function RecordStatus() {
  const r = useStore(session.recorder.state)
  if (!r.active) return null
  return (
    <div className="record-status" role="status" aria-live="off">
      <i />
      <span>
        正在存到「{r.folder}」· {r.rows} 条
        {r.saved > 0 && ` · ${displayBytes(r.bytes)} · ${timestamp(r.saved).slice(0, 8)} 已保存`}
      </span>
      <button className="subtle-link" {...tip('record.stop')} onClick={() => void session.recorder.stop()}>
        停止
      </button>
    </div>
  )
}
