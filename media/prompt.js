// Campo de prompt do claude dentro do xterm. O claude nao sabe do mouse:
// a selecao e so do xterm. Aqui a tela vira um modelo do campo para traduzir
// clique e selecao em setas e apagar, que e o que o claude entende.
//
// O campo fica entre duas linhas de '─'. Cada linha comeca na coluna 2
// ("❯ " na primeira, "  " nas outras). A seta anda um caractere por vez e
// atravessa as linhas: cada linha vale o texto dela mais uma posicao no fim
// (o espaco consumido na quebra ou o Enter). Roda no webview (window.Prompt)
// e no node (require) para os testes.
(function (raiz) {
  const INICIO = 2;

  function regua(linha) {
    return /^─{3,}/.test(linha);
  }

  // Linhas do campo (primeira e ultima, inclusive) em volta da linha y.
  function caixa(linhas, y) {
    if (y < 0 || y >= linhas.length || regua(linhas[y])) return null;
    let topo = y, fim = y;
    while (topo > 0 && !regua(linhas[topo - 1])) topo--;
    while (fim < linhas.length - 1 && !regua(linhas[fim + 1])) fim++;
    if (topo === 0 || fim === linhas.length - 1) return null;
    if (!linhas[topo].startsWith('❯')) return null;
    return { topo, fim };
  }

  function tamanho(linha) {
    return Math.max(0, linha.trimEnd().length - INICIO);
  }

  // Posicao no texto do campo da celula (x, y); celula fora do texto vai
  // para o ponto mais proximo dentro dele.
  function posicao(linhas, cx, x, y) {
    y = Math.min(Math.max(y, cx.topo), cx.fim);
    let p = 0;
    for (let i = cx.topo; i < y; i++) p += tamanho(linhas[i]) + 1;
    return p + Math.min(Math.max(x - INICIO, 0), tamanho(linhas[y]));
  }

  // Teclas para andar `n` posicoes (negativo = para tras).
  function setas(n) {
    return (n < 0 ? '\x1b[D' : '\x1b[C').repeat(Math.abs(n));
  }

  // OSC 52 ("c;<base64>"): o claude copia a selecao dele por aqui. Texto em
  // UTF-8; pedido de leitura ("?") ou vazio devolve null.
  function textoOsc52(dados) {
    const b64 = String(dados).split(';')[1];
    if (!b64 || b64 === '?') return null;
    try {
      return new TextDecoder().decode(Uint8Array.from(atob(b64), c => c.charCodeAt(0)));
    } catch (_) {
      return null;
    }
  }

  // Selecao feita pelo claude -> celulas { ini, fim } (fim fica de fora).
  // `a` e `b` sao as celulas onde o mouse desceu e soltou; `texto`, o que o
  // claude copiou. O texto manda: no duplo clique as duas celulas sao a mesma.
  // Sem ele, ou com texto de fora do campo junto, valem as celulas, cortadas ao
  // campo (o mouse que solta abaixo do campo vai ate o fim dele).
  function trecho(linhas, cx, a, b, texto) {
    const celulas = [];
    for (let y = cx.topo; y <= cx.fim; y++) {
      for (let x = INICIO; x < linhas[y].trimEnd().length; x++) if (/\S/.test(linhas[y][x])) celulas.push({ x, y });
    }
    const [p, q] = a.y < b.y || (a.y === b.y && a.x <= b.x) ? [a, b] : [b, a];
    // O triplo clique marca a linha toda, com o ❯ da frente.
    const busca = String(texto || '').replace(/\s+/g, '').replace(/^❯/, '');
    const tudo = celulas.map(c => linhas[c.y][c.x]).join('');
    const alvo = posicao(linhas, cx, p.x, p.y);
    let melhor = null;
    for (let i = busca ? tudo.indexOf(busca) : -1; i >= 0; i = tudo.indexOf(busca, i + 1)) {
      const ini = celulas[i], fim = celulas[i + busca.length - 1];
      const comeco = posicao(linhas, cx, ini.x, ini.y), final = posicao(linhas, cx, fim.x, fim.y);
      const longe = alvo < comeco ? comeco - alvo : Math.max(0, alvo - final);
      if (!melhor || longe < melhor.longe) melhor = { longe, ini: { ...ini }, fim: { x: fim.x + 1, y: fim.y } };
    }
    if (melhor) {   // espacos nas pontas tambem foram marcados
      const { ini, fim } = melhor;
      for (let n = /^ */.exec(texto)[0].length; n > 0 && ini.x > INICIO && /\s/.test(linhas[ini.y][ini.x - 1]); n--) ini.x--;
      for (let n = / *$/.exec(texto)[0].length; n > 0 && /\s/.test(linhas[fim.y][fim.x] || ''); n--) fim.x++;
      return { ini, fim };
    }
    if (a.x === b.x && a.y === b.y) return null;
    return {
      ini: p.y < cx.topo ? { x: INICIO, y: cx.topo } : { x: p.x, y: p.y },
      fim: q.y > cx.fim ? { x: INICIO + tamanho(linhas[cx.fim]), y: cx.fim } : { x: q.x, y: q.y },
    };
  }

  const api = { trecho, caixa, posicao, setas, regua, textoOsc52 };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else raiz.Prompt = api;
})(typeof window !== 'undefined' ? window : globalThis);
