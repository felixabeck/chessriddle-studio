---
id: play-against-engine
title: Jogar contra um motor
summary: Configure uma partida contra um motor local ou outro humano, defina controlos de tempo e livros de aberturas e jogue a partir de qualquer posição.
source: 99ededc7612811bf
---

Para iniciar uma partida, abra [[page:new-tab]] e clique em {{label:Home.Card.PlayChess.Button}}. Também pode jogar a partir de qualquer posição num tabuleiro de análise clicando em {{label:Board.Action.PlayFromHere}} na barra superior do tabuleiro ou clicando com o botão direito num lance da notação.

Antes de iniciar a partida:
- Para cada lado, escolha {{label:Board.Opponent.Human}} (com um nome) ou {{label:Common.Engine}} (selecione um motor instalado de [[page:engines]] e ajuste as opções UCI para esta partida).
- Clique em {{label:Board.Action.ChangeColors}} para trocar Brancas e Pretas.
- Em {{label:Board.Opponent.TimeSettings}}, um lado humano escolhe {{label:GoMode.Time}} (com {{label:GoMode.Time}} e {{label:Board.Opponent.Increment}}) ou {{label:Board.Opponent.Unlimited}}. Um lado de motor escolhe {{label:Board.Opponent.PerMove}}, em que pensa um tempo fixo em cada lance (3 segundos se não o alterar, ou em vez disso uma profundidade ou um número de nós), ou {{label:Board.Opponent.Clock}}, em que joga com relógio como uma pessoa. Quando ambos os lados jogam com relógio, {{label:Board.Opponent.SameTimeControl}} mantém os tempos iguais: alterar o tempo de um lado altera também o do outro. A opção não aparece enquanto um motor joga com {{label:Board.Opponent.PerMove}}, porque esse motor mantém o seu próprio tempo.
- Para um lado motor, {{label:Board.Opponent.Strength}} oferece {{label:Board.Opponent.FullStrength}} ou {{label:Board.Opponent.LimitedStrength}}. Com {{label:Board.Opponent.LimitedStrength}}, um controlo deslizante define o rating com que o motor joga, por exemplo cerca de 1500 Elo. Só aparece em motores que suportam limitar a força, como o Stockfish. Os threads de CPU e o tamanho do hash do motor estão em {{label:Board.Opponent.AdvancedSettings}}. O Maia não tem força máxima: o seu controlo deslizante define o rating Lichess da pessoa que imita.
- Opcionalmente marque {{label:Board.Opponent.EnableOpeningBook}}, escolha um {{label:Board.Opponent.OpeningBookFile}} e defina {{label:Board.Opponent.OpeningBookMaxPlies}}. Um livro PGN ou EPD dá à partida um início aleatório; não é utilizado se começar a partir da sua própria posição ou dos seus próprios lances.
- Utilize {{label:Board.Action.EditPosition}} no menu {{label:Board.Action.More}} da barra superior do tabuleiro (ou prima `E`) antes de começar se quiser jogar a partir de uma posição personalizada.
- Clique em {{label:Board.Opponent.StartGame}} para começar.

Durante uma partida:
- Os lances antecipados (premoves) estão ativos ao jogar como humano contra um motor.
- Utilize {{label:Board.Action.TakeBack}} na barra superior do tabuleiro para anular o último lance.
- Clique em {{label:Board.Opponent.Resign}} (ou {{label:Board.Opponent.Abort}} num encontro entre motores) para terminar a partida.
- Clique em {{label:Board.Analysis.Analyze}} a qualquer momento para mudar o separador para modo de análise, ou em {{label:Board.Analysis.Logs}} para consultar os registos do motor.
- Quando a partida terminar, clique em {{label:Home.NewGame}} para configurar outra partida.

Para copiar a partida como PGN, escolha {{label:Board.Action.CopyPgn}} no menu {{label:Board.Action.More}} (`Ctrl/Cmd+K`). Antes ou depois de uma partida, {{label:Board.Action.PasteGame}} (`Ctrl/Cmd+V` enquanto o tabuleiro tem o foco) abre o PGN ou FEN da área de transferência num novo separador de análise. Não está disponível enquanto decorre uma partida.
