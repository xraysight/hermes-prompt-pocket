import assert from 'node:assert/strict'
import test from 'node:test'

import { FakeIndexedDB } from './helpers/fake-indexeddb.mjs'
import { loadPlugin } from './helpers/load-plugin.mjs'

test('registers Pocket in the sidebar with a library page and preserves the unbound library actions', async () => {
  const { namespace: api, calls, hooks } = await loadPlugin()
  const contributions = []
  const disposers = []
  let storageTouches = 0
  let restCalls = 0
  let socketCalls = 0
  const ctx = {
    registerMany(items) {
      contributions.push(...items)
      return () => undefined
    },
    onDispose(dispose) {
      disposers.push(dispose)
    },
    os: { writeClipboard: async () => false },
    get storage() {
      storageTouches += 1
      throw new Error('ctx.storage must not be accessed')
    },
    rest() {
      restCalls += 1
    },
    socket() {
      socketCalls += 1
    }
  }

  api.default.register(ctx)
  assert.equal(api.default.id, 'prompt-pocket')
  assert.equal(contributions.some(item => item.area?.startsWith('composer.')), false)
  assert.equal(contributions.some(item => item.area === 'titleBar.center' && typeof item.render === 'function'), true)

  const palette = contributions.filter(item => item.area === 'palette').map(item => item.data)
  const keybinds = contributions.filter(item => item.area === 'keybinds').map(item => item.data)
  assert.deepEqual(Array.from(palette, item => item.id), ['prompt-pocket.open-library'])
  assert.deepEqual(Array.from(keybinds, item => item.id), ['prompt-pocket.open-library'])
  const nav = contributions.filter(item => item.area === 'sidebar.nav')
  assert.equal(nav.length, 1)
  assert.deepEqual({ ...nav[0].data }, { codicon: 'library', label: 'Pocket', path: '/prompt-pocket' })
  const pages = contributions.filter(item => item.area === 'routes')
  assert.equal(pages.length, 1)
  assert.equal(pages[0].data.path, nav[0].data.path)
  assert.equal(typeof pages[0].render, 'function')
  assert.equal(contributions.some(item => item.area === 'titleBar.right'), false)
  const controller = contributions.find(item => item.id === 'dialog-controller').render()
  hooks.render(controller, 'controller')
  palette[0].run()
  assert.equal(hooks.render(controller, 'controller').type.name, 'LibraryDialog')
  assert.equal(keybinds.every(item => Array.isArray(item.defaults) && item.defaults.length === 0), true)
  assert.equal(palette.every(item => keybinds.some(keybind => keybind.id === item.action)), true)

  for (const command of [...palette, ...keybinds]) command.run()
  assert.equal(storageTouches, 0)
  assert.equal(restCalls, 0)
  assert.equal(socketCalls, 0)
  assert.equal(calls.requests.length, 0)
  assert.equal(disposers.length, 1)
  disposers[0]()
})

test('Pocket renders saved prompts inline and keeps the page when its editor closes', async () => {
  const indexedDB = new FakeIndexedDB()
  const id = '40000000-0000-4000-8000-000000000003'
  const date = '2026-09-21T10:00:00.000Z'
  indexedDB.seed('prompt-pocket', 'documents', 'library', {
    schemaVersion: 1,
    prompts: [{ id, name: 'Existing prompt', text: 'Saved text', createdAt: date, updatedAt: date }]
  })
  const { namespace: api, hooks, sdk } = await loadPlugin({ indexedDB })
  const contributions = []
  let dispose
  api.default.register({
    registerMany: items => contributions.push(...items),
    onDispose: fn => { dispose = fn }
  })
  try {
    const route = contributions.find(item => item.area === 'routes')
    assert.ok(route, 'Expected a Pocket page')
    const controller = contributions.find(item => item.id === 'dialog-controller').render()
    const page = route.render()
    const visit = function* (node) {
      if (Array.isArray(node)) {
        for (const child of node) yield* visit(child)
      } else if (node?.props) {
        yield node
        yield* visit(node.props.children)
      }
    }
    assert.equal(hooks.render(controller, 'controller'), null)
    hooks.render(page, 'page')
    for (let i = 0; i < 16; i++) await Promise.resolve()
    const nodes = [...visit(hooks.render(page, 'page'))]
    assert.ok(nodes.some(node => node.type === 'h1' && node.props.children === 'Prompt Pocket'))
    assert.ok(nodes.some(node => node.type === 'pre' && node.props.children === 'Saved text'))
    assert.ok(!nodes.some(node => node.type === sdk.Dialog))

    const edit = nodes.find(node => node.type === sdk.Button && node.props.children === 'Edit')
    assert.ok(edit)
    edit.props.onClick()
    const editor = hooks.render(controller, 'controller')
    assert.equal(editor.props.record.id, id)
    contributions.find(item => item.area === 'palette').data.run()
    assert.equal(hooks.render(controller, 'controller').props.record.id, id)
    editor.props.onClose()
    assert.equal(hooks.render(controller, 'controller'), null)
    edit.props.onClick()
    hooks.render(controller, 'controller').props.onReturn()
    assert.equal(hooks.render(controller, 'controller'), null)

    nodes.find(node => node.type === sdk.Button && node.props.children === 'Import JSON').props.onClick()
    const importer = hooks.render(controller, 'controller')
    assert.equal(importer.type.name, 'ImportDialog')
    importer.props.onBack()
    assert.equal(hooks.render(controller, 'controller'), null)
    assert.ok([...visit(hooks.render(page, 'page'))].some(node => node.type === 'pre' && node.props.children === 'Saved text'))
  } finally {
    hooks.unmount('page')
    hooks.unmount('controller')
    dispose()
  }
})
