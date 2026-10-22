# Gaveta do VS Code

Encosta o mouse na borda da tela (esquerda ou direita, em `config.json`) e a janela do VS Code que ja esta aberta desliza
pra dentro da tela. O mouse sai, ela volta pra fora. O trilho de vidro fica sempre
na borda, no meio da altura da tela.

- Ligar: `gaveta.cmd` (ou `pythonw gaveta.pyw`).
- Pino: trava aberta.
- Seta: recolhe agora.
- Shift + clique direito no trilho: fecha a gaveta e devolve o VS Code pra onde estava.
- Ajustes em `config.json` (criado por voce se quiser mudar):
  `largura` (fracao da tela, 0.55), `espera_abrir` (0.25s), `espera_fechar` (0.6s),
  `titulo` (fim do titulo da janela que vai pra gaveta).

Precisa de `pywebview` e `pillow`. Checagem: `python teste.py`.

Abrir sozinho no login: atalho de `gaveta.cmd` em
`shell:startup` (Win+R).
