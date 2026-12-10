import { firstControl, keepFocusIn } from './focus-rescue'

function setup() {
  document.body.innerHTML = `
    <section id="root">
      <button id="gone">Approve</button>
      <textarea id="target"></textarea>
    </section>
    <button id="outside">Outside</button>
  `
  const root = document.getElementById('root')!
  const target = document.getElementById('target')!
  const stop = keepFocusIn(root, () => target)
  const gone = document.getElementById('gone')!
  return { root, target, gone, stop }
}

// The observer reports after the removal, as a microtask.
const settle = () => new Promise((r) => setTimeout(r, 0))

afterEach(() => {
  document.body.innerHTML = ''
})

describe('keepFocusIn', () => {
  it('moves focus on when the focused element is removed', async () => {
    const { target, gone, stop } = setup()
    gone.focus()
    gone.remove()
    await settle()
    expect(target).toHaveFocus()
    stop()
  })

  it('leaves focus the user moved out of the root where it is', async () => {
    const { gone, stop } = setup()
    gone.focus()
    document.getElementById('outside')!.focus()
    gone.remove()
    await settle()
    expect(document.getElementById('outside')).toHaveFocus()
    stop()
  })

  it('leaves focus the user dropped (a blur) on the page', async () => {
    const { gone, stop } = setup()
    gone.focus()
    gone.blur()
    await settle()
    gone.remove()
    await settle()
    expect(document.body).toHaveFocus()
    stop()
  })

  it('does nothing once stopped', async () => {
    const { gone, stop } = setup()
    gone.focus()
    stop()
    gone.remove()
    await settle()
    expect(document.body).toHaveFocus()
  })
})

describe('firstControl', () => {
  it('prefers a control to an element only script can focus', () => {
    document.body.innerHTML = `
      <div id="a"><p tabindex="-1">Note</p><button>Try again</button></div>
      <div id="b"><p tabindex="-1">Note</p></div>
    `
    expect(firstControl(document.getElementById('a'))).toHaveTextContent(
      'Try again',
    )
    expect(firstControl(document.getElementById('b'))).toHaveTextContent('Note')
    expect(firstControl(null)).toBeNull()
  })
})
