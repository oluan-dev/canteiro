export type Ligado = {
  cartao: string
  url: string
  quadro: string
  lista: string | null
  origem: string | null
  segundos: number
  arquivos: number
  notas: number
  base: number
  ultimoEvento: number
  inicio: number
  totalTarefa: number
  totalBase: number
  limiteOcioso: number
  limiteEncerra: number
}
export type Cartao = { id: string; nome: string; url: string }
export type Lista = { id: string; nome: string; cartoes: Cartao[] }
export type Quadro = { id: string; nome: string; url: string }
export type Escolha = {
  quadros: Quadro[]
  quadroId: string
  listas: Lista[]
  listaId: string
  cartaoId: string
  carregando: boolean
}

declare module 'claude-code' {
  interface PluginState {
    'trello-canteiro': {
      ligado: Ligado | null
      escolha: Escolha | null
      notaAberta: boolean
      aviso: string | null
      semToken: string | null
      tutorial: boolean
    }
  }
}
