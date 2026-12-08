# Gaveta lateral

Um trilho de vidro na borda da tela com um icone por programa (hoje VS Code e Ferdium).
Clique no icone e a janela daquele programa, que ja esta aberta, desliza pra dentro.
O mouse sai da janela, ela volta pra fora. Nao abre por hover.

- Ligar: `gaveta.cmd` (ou `pythonw gaveta.pyw`). A extensao Canteiro sobe sozinha com o VS Code.
- Icone: abre aquele programa; no que ja esta aberto, recolhe; no outro, troca.
- Pino: trava aberta. Seta: recolhe agora.
- Arrastar o trilho (fora dos botoes): sobe/desce; a altura fica em `centro`.
- Shift + clique direito no trilho: fecha a gaveta e devolve as janelas pra onde estavam.
- Ajustes em `config.json`: `lado`, `largura` (fracao da tela, 0.55), `espera_fechar` (0.6s),
  `centro` e `alvos`. Cada alvo: `nome`, `titulo` (fim do titulo da janela) ou `comeco`,
  `programa` (exe aberto se a janela sumiu, ex.: bandeja) e `icone` (path svg 24x24).

Precisa de `pywebview` e `pillow`. Checagem: `python teste.py`.
