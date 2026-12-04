import { createRoot } from 'react-dom/client'
import { App } from './App.tsx'
import { applyLocale, readLocaleSetting } from './i18n.ts'
import './styles.css'

applyLocale(readLocaleSetting())
createRoot(document.getElementById('root')!).render(<App />)
