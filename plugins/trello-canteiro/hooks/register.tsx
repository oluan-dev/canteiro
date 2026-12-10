import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Escolha, Ligado, Lista } from '../types'

// Faixa do Trello acima do prompt. O motor (motor/canteiro.mjs) vive dentro deste complemento e roda
// em qualquer projeto; o estado é por sessão do Claude Code, então cada canteiro tem a sua tarefa.
const ligado = atom({ plugin: 'trello-canteiro', key: 'ligado' } as const, null)
const escolha = atom({ plugin: 'trello-canteiro', key: 'escolha' } as const, null)
const notaAberta = atom({ plugin: 'trello-canteiro', key: 'notaAberta' } as const, false)
const aviso = atom({ plugin: 'trello-canteiro', key: 'aviso' } as const, null)
const semToken = atom({ plugin: 'trello-canteiro', key: 'semToken' } as const, null)
const tutorial = atom({ plugin: 'trello-canteiro', key: 'tutorial' } as const, false)

const FERRAMENTAS_DE_ARQUIVO = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
const PASSO_A_PASSO = [
  'Trello no canteiro: passo a passo',
  '1. Token (uma vez por máquina): a faixa mostra um link do Trello; abra, clique em Permitir, copie o token e digite /trello configurar <token>.',
  '2. Escolher a tarefa: aperte "Trello: escolher tarefa" acima do prompt ou digite /trello. Escolha Quadro, Lista e Cartão e aperte Ligar.',
  '3. Trabalhe normalmente. A faixa verde mostra a tarefa, o tempo e os arquivos; tudo vai para o cartão sozinho (comentários, checklist de arquivos, sua foto).',
  '4. Nota: aperte Nota (ou /trello nota <texto>) ao concluir um passo. O Claude também registra notas sozinho.',
  '5. Trocar ou Encerrar: botões na faixa, ou /trello encerrar. Fechar o Claude Code também encerra, e 4 h sem prompt encerra sozinho.',
  '6. Cartão de outro quadro (Roadmap, LGPD): o trabalho vai para um cartão gêmeo no quadro Tarefas, ligado ao original.',
  '7. Relatório do dia: /trello relatorio (ou ontem, DD/MM; --trello posta no quadro): horas por tarefa e por pessoa.',
  'Cada sessão do Claude Code tem a sua tarefa; várias pessoas podem trabalhar no mesmo cartão. /trello ajuda mostra isto de novo.',
]
type Resposta = Record<string, unknown> & { erro?: string }

const limpa = (s: string) => s.replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{200D}]/gu, '').replace(/\s+/g, ' ').trim()
const corta = (s: string, n: number) => { const t = limpa(s); return t.length > n ? t.slice(0, n - 1) + '…' : t }
function tempo(s: number): string {
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  return h ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m`
}

// Chama o motor na pasta do projeto da sessão; `stdin` leva o JSON dos hooks.
async function motor($: EngineInterface, args: string[], stdin?: unknown): Promise<Resposta> {
  const cwd = await $.session.cwd()
  try {
    const env = await $.process.hookEnv()
    const raiz = env.CLAUDE_PLUGIN_ROOT
    if (!raiz) return { erro: 'CLAUDE_PLUGIN_ROOT vazio' }
    const r = await $.process.run(['node', `${raiz}/motor/canteiro.mjs`, ...args, '--json'], { cwd, env: { ...env, CLAUDE_PROJECT_DIR: cwd }, stdin: stdin ? JSON.stringify(stdin) : undefined, timeoutMs: 90000 })
    const linha = r.stdout.trim().split('\n').pop() ?? ''
    if (!linha.startsWith('{')) return r.exitCode === 0 && !linha ? {} : { erro: (r.stderr || r.stdout || `saiu com ${r.exitCode}`).trim().slice(0, 200) }
    const d = JSON.parse(linha) as Resposta
    if (r.exitCode !== 0 && !d.erro) d.erro = `saiu com ${r.exitCode}`
    return d
  } catch (err) {
    return { erro: err instanceof Error ? err.message : String(err) }
  }
}

async function atualizarStatus($: EngineInterface): Promise<Ligado | null> {
  const d = await motor($, ['status'])
  if (d.erro && !d.semToken) {
    // motor indisponível (pasta trocada, node fora do ar): mantém o último estado conhecido em vez de apagar a faixa
    await update($, aviso, () => `Trello: motor indisponível (${String(d.erro).slice(0, 80)})`)
    return await read($, ligado)
  }
  if (d.semToken) { await update($, semToken, () => String(d.chave ?? '')); return null }
  const novo: Ligado | null = d.ligado
    ? { cartao: String(d.cartao), url: String(d.url), quadro: String(d.quadro), lista: d.lista ? String(d.lista) : null, origem: d.origem ? String(d.origem) : null, segundos: Number(d.segundos), arquivos: Number(d.arquivos), notas: Number(d.notas ?? 0),
        base: Number(d.segundosBase ?? d.segundos), ultimoEvento: Number(d.ultimoEvento ?? Date.now()), inicio: Number(d.inicio ?? Date.now()), totalTarefa: Number(d.totalTarefa ?? d.segundos), totalBase: Number(d.totalTarefa ?? d.segundos) - Number(d.segundos), limiteOcioso: Number(d.limiteOcioso ?? 900), limiteEncerra: Number(d.limiteEncerra ?? 14400) }
    : null
  await update($, ligado, () => novo)
  if (d.encerradaSozinha) $.ui.toast(`Trello: sessão encerrada sozinha, 4 h sem prompt (${corta(String(d.cartao ?? ''), 40)}).`)
  if (Array.isArray(d.varridas) && d.varridas.length) $.ui.toast(`Trello: ${d.varridas.length} sessão(ões) abandonada(s) encerrada(s): ${d.varridas.map(String).join(', ').slice(0, 120)}`)
  if (novo) await update($, aviso, () => null)
  $.ui.status(novo ? `Trello: ${corta(novo.cartao, 50)} · ${tempo(novo.segundos)} nesta sessão · ${tempo(novo.totalTarefa)} na tarefa` : undefined)
  return novo
}

// O relógio da faixa: mesma conta de segundosAgora() do motor, sem rodar node.
function tiquetaque(l: Ligado): Ligado {
  const desde = Math.min(Math.max(0, (Date.now() - l.ultimoEvento) / 1000), l.limiteOcioso)
  const segundos = Math.round(l.base + desde)
  return { ...l, segundos, totalTarefa: Math.round(l.totalBase + segundos) }
}
// Regra do Luan (10/12/2026): só o prompt marca atividade; 20 minutos sem prompt, o relógio para (o motor usa o mesmo limite).
const parado = (l: Ligado) => (Date.now() - l.ultimoEvento) / 1000 >= l.limiteOcioso
// 4 h sem prompt: o motor encerra sozinho no próximo status; a faixa pede esse status assim que o limite passa.
const encerrarSozinha = (l: Ligado) => (Date.now() - l.ultimoEvento) / 1000 >= l.limiteEncerra

async function abrirEscolha($: EngineInterface, quadroId?: string): Promise<void> {
  const atual = await read($, escolha)
  const cwd = await $.session.cwd()
  await update($, escolha, () => ({ quadros: atual?.quadros ?? [], quadroId: quadroId ?? atual?.quadroId ?? '', listas: [], listaId: '', cartaoId: '', carregando: true }))
  const qs = atual?.quadros.length ? { quadros: atual.quadros } : await motor($, ['quadros'])
  if (qs.semToken) { await update($, semToken, () => String(qs.chave ?? '')); await update($, escolha, () => null); return }
  const quadros = (qs.quadros as Escolha['quadros'] | undefined) ?? []
  if (!quadros.length) {
    await update($, escolha, () => null)
    await update($, aviso, () => `Trello: não consegui listar os quadros (${qs.erro ?? 'sem resposta'}).`)
    return
  }
  // lembra o último quadro usado neste projeto (vale entre sessões)
  let lembrado: string | undefined = quadroId
  try {
    if (!lembrado) lembrado = (await $.store.get(`quadro:${cwd}`)) as string | undefined
    if (quadroId) await $.store.set(`quadro:${cwd}`, quadroId)
  } catch {
    // sem store (teste, host sem memória): segue com o primeiro quadro
  }
  const qId = quadros.some(q => q.id === lembrado) ? lembrado! : quadros[0]!.id
  const ls = await motor($, ['listar', '--quadro', qId])
  const listas = ((ls.listas as Lista[] | undefined) ?? []).filter(l => l.cartoes.length)
  const primeira = listas.find(l => /andamento/i.test(l.nome)) ?? listas[0]
  await update($, escolha, () => ({ quadros, quadroId: qId, listas, listaId: primeira?.id ?? '', cartaoId: primeira?.cartoes[0]?.id ?? '', carregando: false }))
  if (ls.erro) await update($, aviso, () => `Trello: ${ls.erro}`)
}

async function encerrar($: EngineInterface, texto = ''): Promise<string> {
  const d = await motor($, ['encerrar', ...(texto ? [texto] : [])])
  if (d.erro && /Nenhuma tarefa ligada/.test(String(d.erro))) { await update($, ligado, () => null); $.ui.status(undefined); return 'Trello: essa sessão já tinha sido encerrada (faixa limpa).' }
  if (d.erro) return `Trello: não encerrou (${d.erro}).`
  await update($, ligado, () => null)
  await update($, notaAberta, () => false)
  $.ui.status(undefined)
  return `Trello: sessão encerrada · ${tempo(Number(d.segundos))} · ${String(d.arquivos)} arquivos.`
}

async function ligarCartao($: EngineInterface, chave: string): Promise<string> {
  const anterior = (await read($, ligado)) ? await encerrar($, 'trocando de tarefa') : ''
  const d = await motor($, ['escolher', chave])
  if (d.erro || d.ok === false) return `${anterior ? anterior + '\n' : ''}Trello: ${String(d.erro ?? 'não ligou')}`
  await update($, escolha, () => null)
  await update($, aviso, () => null)
  const l = await atualizarStatus($)
  const extra = [d.movido ? 'movido para Em andamento' : '', d.gemeoCriado ? 'cartão gêmeo criado em Tarefas' : d.gemeo ? 'trabalhando no gêmeo em Tarefas' : ''].filter(Boolean).join(' · ')
  return `${anterior ? anterior + '\n' : ''}Trello: ligado a "${l?.cartao ?? ''}"${extra ? ` (${extra})` : ''}.`
}

async function ligar($: EngineInterface): Promise<void> {
  const e = await read($, escolha)
  if (!e?.cartaoId) return
  await update($, escolha, () => ({ ...e, carregando: true }))
  const msg = await ligarCartao($, e.cartaoId)
  if ((await read($, escolha))?.carregando) { await update($, escolha, () => ({ ...e, carregando: false })); await update($, aviso, () => msg) }
  else $.ui.toast(msg)
}

async function anotar($: EngineInterface, texto: string): Promise<string> {
  if (!texto.trim()) return 'Trello: a nota está vazia.'
  const d = await motor($, ['nota', texto.trim()])
  if (d.erro) return `Trello: a nota não foi (${d.erro}).`
  await update($, notaAberta, () => false)
  await atualizarStatus($)
  return 'Trello: nota registrada no cartão.'
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'trello', description: 'Trello: escolher a tarefa deste canteiro, anotar, ver status, encerrar ou configurar o token', argumentHint: '[nota <texto> | status | encerrar [texto] | relatorio [hoje|ontem|DD/MM] [--trello] | configurar <token> | <nome do cartão>]' })
    await $.tool.register({
      name: 'trello_nota',
      description: 'Registra uma nota de progresso no cartão do Trello ligado a esta sessão (use ao concluir um passo relevante da tarefa: conserto aplicado, teste que passou, decisão tomada, PR aberto). Uma frase em português dizendo o que foi feito e o resultado.',
      inputSchema: { type: 'object', properties: { texto: { type: 'string', description: 'A nota, em uma frase.' } }, required: ['texto'] },
      isConcurrencySafe: true,
      whenToUse: 'Só quando há tarefa do Trello ligada (a faixa verde acima do prompt). Uma nota por passo concluído, não por ferramenta.',
    })
    await atualizarStatus($)
    // primeira vez nesta máquina: passo a passo na faixa até a pessoa apertar Entendi
    try { if (!(await $.store.get('tutorial-visto'))) await update($, tutorial, () => true) } catch { /* sem store */ }
    $.clock.every(60000, () => { void (async () => { const l = await read($, ligado); if (l && encerrarSozinha(l)) await atualizarStatus($); else await update($, ligado, x => (x ? tiquetaque(x) : x)) })() })
    $.clock.every(5 * 60000, () => { void atualizarStatus($) })
    return next(e)
  })

  on('tool.call', { tool: 'mcp__trello-canteiro__trello_nota' }, async ($, e) => {
    const texto = String((e as unknown as { texto?: unknown }).texto ?? '')
    const r = await anotar($, texto)
    return { result: r } // ferramenta registrada sem outputSchema: o resultado é texto
  })

  on('command.run', { command: 'trello' }, async ($, e) => {
    const [sub, ...resto] = e.args.trim().split(/\s+/)
    const texto = resto.join(' ')
    if (sub === 'nota') return { text: await anotar($, texto) }
    if (sub === 'encerrar') return { text: await encerrar($, texto) }
    if (sub === 'configurar') {
      const d = await motor($, ['configurar', texto])
      if (d.erro) return { text: `Trello: ${d.erro}` }
      await update($, semToken, () => null)
      const q = await motor($, ['quem'])
      return { text: q.erro ? `Trello: token gravado, mas a conferência falhou (${q.erro}).` : `Trello: token gravado. Você é ${String(q.texto)}.` }
    }
    if (sub === 'ajuda' || sub === 'help') return { text: PASSO_A_PASSO.join('\n') }
    if (sub === 'relatorio') {
      const d = await motor($, ['relatorio', ...resto])
      return { text: d.erro ? `Trello: ${d.erro}` : String(d.texto ?? '') }
    }
    if (sub === 'status') {
      const l = await atualizarStatus($)
      return { text: l ? `Trello: ${l.cartao} (${l.quadro}${l.lista ? ` › ${l.lista}` : ''})${l.origem ? `\nGêmeo de ${l.origem}` : ''}\n${tempo(tiquetaque(l).segundos)} nesta sessão · ${tempo(tiquetaque(l).totalTarefa)} na tarefa (todas as sessões) · ${l.arquivos} arquivos · ${l.notas} notas\n${l.url}` : 'Trello: nenhuma tarefa ligada nesta sessão. Use /trello para escolher.' }
    }
    if (sub && sub !== 'escolher') return { text: await ligarCartao($, e.args.trim()) }
    void abrirEscolha($)
    return { text: 'Trello: escolha o quadro, a lista e o cartão na faixa acima do prompt e aperte Ligar.' }
  })

  on('prompt.submit', async ($, e, next) => {
    void (async () => { await motor($, ['hook-atividade']); await atualizarStatus($) })()
    return next(e)
  })

  on('tool.call', async ($, e, next) => {
    const r = await next(e)
    try {
      if (FERRAMENTAS_DE_ARQUIVO.has(String(e.tool)) && (await read($, ligado))) {
        const arq = (e as unknown as { file_path?: string; notebook_path?: string })
        void (async () => { await motor($, ['hook-arquivo'], { tool_input: { file_path: arq.file_path ?? arq.notebook_path } }); await atualizarStatus($) })()
      }
    } catch {
      // a faixa nunca pode derrubar uma ferramenta
    }
    return r
  })

  on('turn.complete', async ($, e, next) => {
    void (async () => { if (await read($, ligado)) await motor($, ['hook-batida'], { resposta: e.answer }); await atualizarStatus($) })()
    return next(e)
  })

  on('session.end', async ($, e, next) => {
    if ((e.reason === 'prompt_input_exit' || e.reason === 'logout' || e.reason === 'clear') && (await read($, ligado))) await motor($, ['hook-fim'])
    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const { Box, Text, Button, Select, Input } = $.ui.resolve(e)
    const l = await read($, ligado)
    const esc = await read($, escolha)
    const av = await read($, aviso)
    const nota = await read($, notaAberta)
    const chave = await read($, semToken)
    const tut = await read($, tutorial)
    const largura = Math.max(40, e.props.bodyColumns)

    // primeira vez nesta máquina: o passo a passo completo, até o Entendi
    if (tut) {
      return (
        <Box flexDirection="column" borderStyle="round" borderColor="cyan" paddingX={1}>
          <Text color="cyan">{PASSO_A_PASSO[0]}</Text>
          {PASSO_A_PASSO.slice(1).map(l => <Text dimColor>{corta(l, largura)}</Text>)}
          {chave !== null && <Text color="yellow">{corta(`Agora: abra https://trello.com/1/authorize?expiration=never&name=Rangel%20OS%20Canteiro&scope=read,write&response_type=token&key=${chave} , clique em Permitir e digite /trello configurar <token>`, largura)}</Text>}
          <Box gap={2}>
            <Button key="entendi" label="Entendi" variant="primary" onPress={() => { void (async () => { try { await $.store.set('tutorial-visto', true) } catch { /* sem store */ } await update($, tutorial, () => false) })() }} />
            <Button key="ajuda-depois" label="Ver depois com /trello ajuda" plain onPress={() => { void update($, tutorial, () => false) }} />
          </Box>
        </Box>
      )
    }

    // 0) sem token nesta máquina
    if (chave !== null) {
      return (
        <Box flexDirection="column" borderStyle="round" borderColor="yellow" paddingX={1}>
          <Text color="yellow">Trello: falta o seu token nesta máquina.</Text>
          <Text dimColor>{corta(`1) Abra https://trello.com/1/authorize?expiration=never&name=Rangel%20OS%20Canteiro&scope=read,write&response_type=token&key=${chave} e clique em Permitir`, largura)}</Text>
          <Text dimColor>2) Digite: /trello configurar &lt;token&gt;</Text>
        </Box>
      )
    }

    // 1) escolhendo: quadro › lista › cartão
    if (esc) {
      if (esc.carregando) {
        return (
          <Box borderStyle="round" borderColor="cyan" paddingX={1}>
            <Text color="cyan">Trello</Text><Text dimColor>  um momento…</Text>
          </Box>
        )
      }
      const lista = esc.listas.find(x => x.id === esc.listaId)
      const atual = l ? `Ligar vai encerrar "${corta(l.cartao, 40)}" e ligar a nova.` : null
      const outroQuadro = esc.quadros[0] && esc.quadroId !== esc.quadros[0].id ? 'Cartão de outro quadro: o trabalho vai para um gêmeo em Tarefas.' : null
      return (
        <Box flexDirection="column" borderStyle="round" borderColor="cyan" paddingX={1}>
          <Text color="cyan">Trello · escolha a tarefa</Text>
          <Select key="quadro" label="Quadro:" value={esc.quadroId}
            options={esc.quadros.map(q => ({ value: q.id, label: corta(q.nome, 40) }))}
            onSelect={v => { void abrirEscolha($, v) }} />
          <Select key="lista" label="Lista:" value={esc.listaId}
            options={esc.listas.map(x => ({ value: x.id, label: `${corta(x.nome, 30)} (${x.cartoes.length})` }))}
            onSelect={v => { void update($, escolha, a => a ? { ...a, listaId: v, cartaoId: a.listas.find(x => x.id === v)?.cartoes[0]?.id ?? '' } : a) }} />
          <Select key="cartao" label="Cartão:" value={esc.cartaoId} autoFocus
            options={(lista?.cartoes ?? []).map(c => ({ value: c.id, label: corta(c.nome, Math.max(30, largura - 14)) }))}
            onSelect={v => { void update($, escolha, a => (a ? { ...a, cartaoId: v } : a)) }} />
          <Box gap={2}>
            <Button key="ligar" label="Ligar" variant="primary" onPress={() => { void ligar($) }} />
            <Button key="fechar" label="Fechar" role="dismiss" onPress={() => { void update($, escolha, () => null); void update($, aviso, () => null) }} />
          </Box>
          {outroQuadro && <Text dimColor>{outroQuadro}</Text>}
          {atual && <Text dimColor>{atual}</Text>}
          {av && <Text color="yellow">{av}</Text>}
        </Box>
      )
    }

    // 2) tarefa ligada
    if (l) {
      const linha1 = `Trello: ${corta(l.cartao, Math.max(20, largura - 10))}`
      const lt = tiquetaque(l)
      const desde = new Date(l.inicio).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
      const linhaTempo = `Tempo: ${tempo(lt.segundos)} nesta sessão (desde ${desde}) · ${tempo(lt.totalTarefa)} na tarefa, todas as sessões`
      const linha2 = `${l.lista ? corta(l.lista, 24) + ' · ' : ''}${l.arquivos} arquivos · ${l.notas} notas${l.origem ? ' · gêmeo' : ''}`
      return (
        <Box flexDirection="column" borderStyle="round" borderColor="green" paddingX={1}>
          <Text color="green">{linha1}</Text>
          <Text color={parado(l) ? 'yellow' : 'cyan'}>{corta(linhaTempo, largura)}</Text>
          {parado(l) && <Text color="yellow">PARADO: 20 min sem prompt. O relógio volta no próximo prompt; com 4 h sem prompt a sessão encerra sozinha.</Text>}
          <Text dimColor>{linha2}</Text>
          <Box gap={1}>
            <Button key="nota" label="Nota" onPress={() => { void update($, notaAberta, v => !v) }} />
            <Button key="trocar" label="Trocar" onPress={() => { void (async () => { $.ui.toast(await encerrar($, 'trocando de tarefa')); await abrirEscolha($) })() }} />
            <Button key="encerrar" label="Encerrar" onPress={() => { void (async () => { $.ui.toast(await encerrar($)) })() }} />
            <Button key="abrir" label="Link" plain onPress={() => { $.ui.toast(l.url, { timeoutMs: 8000 }) }} />
          </Box>
          {nota && (
            <Input key="nota-texto" label="Nota:" placeholder="o que foi feito e o resultado" submitLabel="anotar" autoFocus
              onSubmit={v => { void (async () => { $.ui.toast(await anotar($, v)) })() }} />
          )}
          {av && <Text color="yellow">{av}</Text>}
        </Box>
      )
    }

    // 3) nada ligado
    return (
      <Box gap={1}>
        <Button key="escolher" label="Trello: escolher tarefa" plain onPress={() => { void abrirEscolha($) }} />
        {av && <Text color="yellow">{av}</Text>}
      </Box>
    )
  })
}
