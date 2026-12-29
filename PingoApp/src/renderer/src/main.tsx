import { createRoot } from 'react-dom/client'
import type { PingoBridge } from '../../shared/types'
import { App } from './App'
import './style.css'

declare global { interface Window { pingo: PingoBridge } }

createRoot(document.getElementById('root')!).render(<App />)
