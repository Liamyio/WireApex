const list = document.getElementById('list')
const ok = document.getElementById('ok')
let ports = []
let selected

function draw() {
  if (!ports.some((p) => p.id === selected)) selected = ports.find((p) => p.usb)?.id
  document.getElementById('empty').hidden = ports.some((p) => p.usb)
  ok.disabled = selected === undefined
  list.replaceChildren(
    ...ports.map((port) => {
      const item = document.createElement('button')
      const detail = document.createElement('small')
      item.setAttribute('role', 'option')
      item.setAttribute('aria-selected', String(port.id === selected))
      item.textContent = port.path
      detail.textContent = port.name
      item.append(detail)
      item.onclick = () => {
        selected = port.id
        draw()
        ok.focus()
      }
      item.ondblclick = () => window.chooser.pick(port.id)
      return item
    }),
  )
}
ok.onclick = () => window.chooser.pick(selected)
document.getElementById('cancel').onclick = () => window.chooser.pick('')
addEventListener('keydown', (e) => {
  if (e.key === 'Escape') window.chooser.pick('')
})
window.chooser.onPorts((next) => {
  ports = next
  draw()
})
