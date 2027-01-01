import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { session } from './components/common'
import './styles.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
window.addEventListener('beforeunload', (e) => {
  if (!session.asksBeforeClosing) return
  e.preventDefault()
  // The files would otherwise miss the last seconds.
  void session.recorder.save()
})
window.addEventListener('pagehide', () => {
  void session.disconnect()
})
if (import.meta.hot)
  import.meta.hot.dispose(() => {
    void session.disconnect()
    session.engine.stop()
  })
