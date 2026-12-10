import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { createStore } from './data'
import './styles.css'

// The one store for the page. Anything else that reads or changes the data
// (the assistant's tools) must be handed this same instance.
const store = createStore()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App store={store} />
  </StrictMode>,
)
