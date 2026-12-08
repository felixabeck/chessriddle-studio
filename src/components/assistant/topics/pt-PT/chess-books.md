---
id: chess-books
title: Livros de xadrez (PDF)
summary: Abre um livro de xadrez em PDF ao lado do tabuleiro, clica num diagrama para colocar a sua posição no tabuleiro e analisa-a.
source: bff591781dac6e36
---

Para abrir um livro de xadrez, escolhe {{label:Menu.File}} -> {{label:Menu.File.OpenBook}} ou clica em {{label:Home.Card.OpenBook.Button}} em [[page:new-tab]] e escolhe um ficheiro PDF. O livro abre num separador de análise: o tabuleiro à esquerda, as páginas no painel {{label:Board.Tabs.Book}} à direita. O Studio lembra-se da página onde estavas, também depois de reiniciar.

- O Studio encontra sozinho os diagramas de cada página. Passa o ponteiro sobre um diagrama para ver o contorno e clica nele.
- Se um diagrama não tiver contorno, clica em {{label:Book.SelectDiagram}} e desenha uma caixa à volta.
- Uma janela mostra a posição reconhecida. Compara-a com o livro, corrige casas se for preciso, escolhe quem joga e clica em {{label:Book.Dialog.Analyse}}. Se o livro mostrar o tabuleiro do lado das pretas, clica primeiro em {{label:Book.Dialog.TurnBoard}}.
- A posição substitui a partida no tabuleiro deste separador. Se essa partida tiver alterações por guardar, o Studio pergunta primeiro.
- O reconhecimento corre neste computador e não precisa de ligação de IA. Com uma ligação de IA em [[settings-category:coach]], a janela também pode ler o diagrama com IA. Antes da primeira leitura, o Studio diz o que envia.
- Se o ficheiro do livro foi movido ou renomeado, o painel oferece {{label:Book.OpenAgain}}.
