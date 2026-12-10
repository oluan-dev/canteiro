import { expect, test } from 'claude-code/testing'

const FAIXA = {
  plugin: 'trello-canteiro',
  component: 'AbovePrompt',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10, bodyColumns: 100, scroll: { offset: 0, bodyRows: 9 } },
} as const

const json = (o: unknown) => ({ value: { exitCode: 0, stdout: JSON.stringify(o) + '\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
const base = (on: Parameters<Parameters<typeof test>[1]>[1]) => {
  on('command.register', () => ({ value: { command: 'trello' } }))
  on('tool.register', () => ({ value: { tool: 'mcp__trello-canteiro__trello_nota' } }))
  on('store.get', () => ({ value: true }))
  on('store.set', () => ({ value: undefined }))
  on('session.cwd', () => ({ value: '/proj' }))
  on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_ROOT: '/plug' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
}

test('sem tarefa ligada, a faixa mostra só o botão de escolher', async ($, on) => {
  base(on)
  on('process.run', () => json({ ligado: false }))
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...FAIXA, surface })
    expect(await ui.find({ key: 'escolher' })).toBeDefined()
    await ui.unmount()
  }
})

test('sem token, a faixa explica como configurar', async ($, on) => {
  base(on)
  on('process.run', () => json({ ok: false, semToken: true, chave: 'abc' }))
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...FAIXA, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /falta o seu token/ })).toBeDefined()
  await ui.unmount()
})

test('o botão abre os menus de quadro, lista e cartão; Ligar liga; a nota vai pelo motor', async ($, on) => {
  base(on)
  let ligada = false
  const chamadas: string[] = []
  on('process.run', (_, e) => {
    const args = e.argv.join(' ')
    chamadas.push(args)
    expect(e.argv[1]).toBe('/plug/motor/canteiro.mjs')
    if (args.includes(' quadros')) return json({ quadros: [{ id: 'q1', nome: 'Rangel OS · Tarefas', url: 'u' }] })
    if (args.includes(' listar')) return json({ quadro: { id: 'q1', nome: 'Rangel OS · Tarefas', url: 'u' }, listas: [{ id: 'l1', nome: '🔧 Em andamento', cartoes: [{ id: 'c1', nome: 'Ajustar o robô do Sólides', url: 'u1' }, { id: 'c2', nome: 'Lançamento de vagas', url: 'u2' }] }] })
    if (args.includes(' escolher')) { ligada = true; return json({ ok: true, cartao: 'Ajustar o robô do Sólides', url: 'u1', movido: false }) }
    if (args.includes(' nota')) return json({ ok: true, notas: 3 })
    if (args.includes(' status')) return json(ligada ? { ligado: true, cartao: 'Ajustar o robô do Sólides', url: 'u1', quadro: 'Rangel OS · Tarefas', lista: '🔧 Em andamento', segundos: 4320, segundosBase: 4320, ultimoEvento: Date.now(), inicio: Date.now() - 4320000, totalTarefa: 10000, limiteOcioso: 900, arquivos: 3, notas: 2 } : { ligado: false })
    return json({ erro: 'comando inesperado ' + args })
  })
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...FAIXA, surface: 'terminal' })
  await ui.press({ key: 'escolher' })
  expect(await ui.find({ key: 'quadro' })).toBeDefined()
  expect(await ui.find({ key: 'lista' })).toBeDefined()
  await ui.select({ key: 'cartao', value: 'c2' })
  await ui.press({ key: 'ligar' })
  expect(chamadas.some(c => c.includes('escolher c2'))).toBe(true)
  expect(await ui.find({ type: 'Text', text: /Ajustar o robô/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /1h 12m/ })).toBeDefined()
  // o nome da lista entra sem o emoji
  expect((await ui.find({ type: 'Text', text: /Em andamento/ }))?.text.includes('🔧')).toBe(false)
  await ui.unmount()

  const r = await $.tool.call({ tool: 'mcp__trello-canteiro__trello_nota', texto: 'teste passou' })
  expect(chamadas.some(c => c.includes('nota teste passou'))).toBe(true)
  expect(r).toBeDefined()
})

test('na primeira vez, a faixa mostra o passo a passo até o Entendi', async ($, on) => {
  on('command.register', () => ({ value: { command: 'trello' } }))
  on('tool.register', () => ({ value: { tool: 'mcp__trello-canteiro__trello_nota' } }))
  on('session.cwd', () => ({ value: '/proj' }))
  on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_ROOT: '/plug' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  let visto = false
  on('store.get', () => ({ value: visto ? true : undefined }))
  on('store.set', () => { visto = true; return { value: undefined } })
  on('process.run', () => json({ ligado: false }))
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...FAIXA, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /passo a passo/ })).toBeDefined()
  await ui.press({ key: 'entendi' })
  expect(visto).toBe(true)
  expect(await ui.find({ key: 'escolher' })).toBeDefined()
  await ui.unmount()
})

test('20 minutos sem prompt: o relógio para e a faixa mostra PARADO', async ($, on) => {
  base(on)
  on('process.run', () => json({ ligado: true, cartao: 'Ajustar o robô do Sólides', url: 'u1', quadro: 'Rangel OS · Tarefas', lista: '🔧 Em andamento', segundos: 4320, segundosBase: 3600, ultimoEvento: Date.now() - 25 * 60000, inicio: Date.now() - 3 * 3600000, totalTarefa: 10000, limiteOcioso: 1200, arquivos: 3, notas: 2 }))
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...FAIXA, surface: 'terminal' })
  // base 1h + no máximo 20 min = 1h 20m, nunca 1h 25m
  expect(await ui.find({ type: 'Text', text: /1h 20m nesta sessão/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^PARADO: 20 min sem prompt/ })).toBeDefined()
  await ui.unmount()
})
