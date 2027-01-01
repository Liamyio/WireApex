import { ArrowDown, ArrowUp, Pencil, Trash2 } from 'lucide-react'
import { IconButton } from '../common'
import type { Tip } from '../tips'

/** Order, edit and delete one entry of a list. */
export function RowTools<T>({
  list,
  item,
  name,
  tips,
  set,
  edit,
}: {
  list: T[]
  item: T
  name: string
  tips: Record<'up' | 'down' | 'edit' | 'delete', Tip>
  set: (list: T[]) => void
  edit: () => void
}) {
  const at = list.indexOf(item)
  const move = (by: number) => {
    const next = [...list]
    next.splice(at + by, 0, ...next.splice(at, 1))
    set(next)
  }
  return (
    <div className="row icon-group">
      <IconButton label="上移" tip={tips.up} why="已经在最前面" disabled={!at} onClick={() => move(-1)}>
        <ArrowUp size={15} />
      </IconButton>
      <IconButton
        label="下移"
        tip={tips.down}
        why="已经在最后面"
        disabled={at === list.length - 1}
        onClick={() => move(1)}
      >
        <ArrowDown size={15} />
      </IconButton>
      <IconButton label={`编辑 ${name}`} tip={tips.edit} onClick={edit}>
        <Pencil size={15} />
      </IconButton>
      <IconButton
        label={`删除 ${name}`}
        tip={tips.delete}
        onClick={() => set(list.filter((x) => x !== item))}
      >
        <Trash2 size={15} />
      </IconButton>
    </div>
  )
}
