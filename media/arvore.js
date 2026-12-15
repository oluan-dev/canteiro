// Arvore de paineis de uma guia. Cada no e uma sessao ou uma divisao com dois
// filhos. Roda no webview (window.Arvore) e no node (require) para os testes.
(function (raiz) {
  let contador = 0;

  function novoId(prefixo) {
    contador += 1;
    return prefixo + Date.now().toString(36) + contador.toString(36);
  }

  // modelo e esforco vazios = o padrao do proprio claude.
  // nome vazio = mostra o nome da pasta.
  // conversa/transcrito ficam vazios ate o claude dizer qual conversa ele
  // criou; inventar um id aqui so dava erro na hora de abrir.
  function sessao(pasta, prefs = {}) {
    return {
      tipo: 'sessao', id: novoId('s'), pasta, nome: '', conversa: '', transcrito: '',
      modelo: prefs.modelo || '', esforco: prefs.esforco || '',
    };
  }

  // Devolve { no, pai, indice } do no com esse id; pai null quando e a raiz.
  function achar(no, id, pai = null, indice = -1) {
    if (no.id === id) return { no, pai, indice };
    if (no.tipo !== 'divisao') return null;
    for (let i = 0; i < no.filhos.length; i++) {
      const r = achar(no.filhos[i], id, no, i);
      if (r) return r;
    }
    return null;
  }

  // Troca a sessao `id` por uma divisao que a contem ao lado de `nova`.
  // eixo 'linha' poe lado a lado, 'coluna' empilha. Devolve a nova raiz.
  function dividir(arvore, id, eixo, nova) {
    const achado = achar(arvore, id);
    if (!achado || achado.no.tipo !== 'sessao') return arvore;
    const divisao = { tipo: 'divisao', id: novoId('d'), eixo, tam: 50, filhos: [achado.no, nova] };
    if (!achado.pai) return divisao;
    achado.pai.filhos[achado.indice] = divisao;
    return arvore;
  }

  // Tira a sessao `id`; o irmao dela sobe no lugar do pai. Devolve a nova
  // raiz, ou null quando era a ultima sessao da guia.
  function fechar(arvore, id) {
    const achado = achar(arvore, id);
    if (!achado) return arvore;
    if (!achado.pai) return null;
    const irmao = achado.pai.filhos[achado.indice === 0 ? 1 : 0];
    const avo = achar(arvore, achado.pai.id);
    if (!avo.pai) return irmao;
    avo.pai.filhos[avo.indice] = irmao;
    return arvore;
  }

  // Move a sessao `arrastado` para junto de `alvo`. zona 'esquerda'/'direita'/
  // 'cima'/'baixo' refaz a divisao desse lado do alvo; 'centro' so troca as
  // duas de lugar. Refazer a divisao e o que solta a altura de uma coluna da
  // outra: duas colunas de duas sessoes tem um divisor proprio cada.
  function mover(arvore, arrastado, alvo, zona) {
    if (arrastado === alvo) return arvore;
    const a = achar(arvore, arrastado);
    const b = achar(arvore, alvo);
    if (!a || !b || a.no.tipo !== 'sessao' || b.no.tipo !== 'sessao') return arvore;

    if (zona === 'centro') {
      let raiz = arvore;
      if (a.pai) a.pai.filhos[a.indice] = b.no; else raiz = b.no;
      if (b.pai) b.pai.filhos[b.indice] = a.no; else raiz = a.no;
      return raiz;
    }

    const sem = fechar(arvore, arrastado);
    if (!sem) return arvore;
    return achar(sem, alvo) ? encostar(sem, alvo, a.no, zona) : arvore;
  }

  // Poe o no `nova` num dos lados da sessao `alvo`. Devolve a nova raiz.
  function encostar(arvore, alvo, nova, zona) {
    const novo = achar(arvore, alvo);
    const antes = zona === 'esquerda' || zona === 'cima';
    const divisao = {
      tipo: 'divisao', id: novoId('d'), tam: 50,
      eixo: zona === 'esquerda' || zona === 'direita' ? 'linha' : 'coluna',
      filhos: antes ? [nova, novo.no] : [novo.no, nova],
    };
    if (!novo.pai) return divisao;
    novo.pai.filhos[novo.indice] = divisao;
    return arvore;
  }

  // Sessao muda de guia em dois passos, porque as duas guias podem estar em
  // listas diferentes (cada canteiro tem a sua). Tirar devolve a lista sem ela,
  // o no e a guia de onde saiu; guia que ficou vazia sai da lista junto.
  function tirarSessao(guias, id) {
    const de = guias.find(g => g.raiz && achar(g.raiz, id));
    if (!de) return null;
    const { no } = achar(de.raiz, id);
    const raiz = fechar(de.raiz, id);
    if (!raiz) return { guias: guias.filter(g => g !== de), no, de, vazia: true };
    de.raiz = raiz;
    return { guias, no, de, vazia: false };
  }

  // Poe na guia `onde.guia`, ao lado de `onde.alvo` (ou da primeira sessao).
  // Sem guia, a sessao vira guia propria no fim da lista, com o nome da guia de
  // onde saiu; se era a unica de la, e a mesma guia que muda. Devolve a guia.
  function porSessao(guias, tirada, onde = {}) {
    const { no, de, vazia } = tirada;
    const g = onde.guia && guias.find(x => x.id === onde.guia);
    if (g) {
      const alvo = onde.alvo && achar(g.raiz, onde.alvo) ? onde.alvo : primeira(g.raiz).id;
      const zona = !onde.zona || onde.zona === 'centro' ? 'direita' : onde.zona;
      g.raiz = encostar(g.raiz, alvo, no, zona);
      return g;
    }
    const nova = vazia ? de : { id: novoId('g'), nome: de.nome, pasta: no.pasta, raiz: no };
    guias.push(nova);
    return nova;
  }

  function sessoes(no) {
    if (!no) return [];
    if (no.tipo === 'sessao') return [no];
    return no.filhos.flatMap(sessoes);
  }

  function primeira(no) {
    return sessoes(no)[0] || null;
  }

  // O que o disco guarda: tira campos de runtime e confere a forma, para um
  // estado corrompido nao derrubar a extensao inteira.
  function valida(no) {
    if (!no || typeof no !== 'object') return false;
    if (no.tipo === 'sessao') {
      const opcional = v => v === undefined || typeof v === 'string';
      return typeof no.id === 'string' && typeof no.pasta === 'string' &&
        opcional(no.modelo) && opcional(no.esforco) && opcional(no.nome) &&
        opcional(no.conversa) && opcional(no.transcrito);
    }
    if (no.tipo === 'divisao') {
      return (no.eixo === 'linha' || no.eixo === 'coluna') &&
        Array.isArray(no.filhos) && no.filhos.length === 2 && no.filhos.every(valida);
    }
    return false;
  }

  // O claude poe o nome da conversa no titulo do terminal. Mas o titulo tambem
  // carrega lixo: caminho de pasta posto pelo shell e o rotulo generico de
  // quando a conversa ainda nao tem nome. Devolve '' nesses casos.
  const TITULOS_VAZIOS = new Set([
    'claude code', 'claude', 'windows powershell', 'powershell', 'cmd.exe', 'pwsh',
  ]);

  function nomeDeTitulo(titulo) {
    const t = String(titulo || '').trim();
    if (!t || t.length > 60) return '';
    if (/[\\/]/.test(t) || /^[a-z]:$/i.test(t)) return ''; // caminho, nao nome
    if (TITULOS_VAZIOS.has(t.toLowerCase())) return '';
    return t;
  }

  // Move `arrastado` para antes ou depois de `alvo`. Devolve uma lista nova.
  function reordenar(lista, arrastado, alvo, antes) {
    if (arrastado === alvo) return lista.slice();
    const de = lista.findIndex(x => x.id === arrastado);
    if (de < 0) return lista.slice();
    const resto = lista.filter(x => x.id !== arrastado);
    const para = resto.findIndex(x => x.id === alvo);
    if (para < 0) return lista.slice();
    resto.splice(antes ? para : para + 1, 0, lista[de]);
    return resto;
  }

  // Parada: nem pedido seu (`pedido`, do arquivo da conversa) nem clique seu
  // nela (`usada`) ha `dias` dias. Sem data nenhuma, nao da para dizer: fica.
  // Devolve quantos dias esta parada, ou 0.
  function parada(no, pedido, agora, dias) {
    const ultimo = Math.max(no.usada || 0, pedido || 0);
    if (!ultimo) return 0;
    const d = Math.floor((agora - ultimo) / 86400000);
    return d >= dias ? d : 0;
  }

  const api = {
    sessao, achar, dividir, fechar, mover, sessoes, primeira, valida, novoId,
    reordenar, nomeDeTitulo, parada, tirarSessao, porSessao,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else raiz.Arvore = api;
})(typeof window !== 'undefined' ? window : globalThis);
