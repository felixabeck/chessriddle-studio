---
id: puzzles
title: Problemas e treino tático
summary: Resolva tática com o treino em linha ChessRiddle ou com bases de dados de problemas offline.
source: 2d4ef8ea80d2d71b
---

Para começar a resolver problemas, abra [[page:new-tab]] e clique em {{label:Home.Card.Puzzle.Title}}.

Quando o treino ChessRiddle estiver disponível, pode alternar entre {{label:Puzzle.Source.ChessRiddle}} e {{label:Puzzle.Source.Offline}} usando o seletor de fonte no topo do painel de problemas (ou clicar em {{label:Puzzle.Source.UseOffline}} para ir diretamente para os problemas offline). O seletor também oferece {{label:Puzzle.Source.Lessons}} e aparece mesmo quando o treino ChessRiddle não está disponível.

**{{label:Puzzle.Source.ChessRiddle}}** requer uma conta ChessRiddle ligada (pode ligá-la diretamente a partir do painel de problemas ou em [[page:accounts]]):
- Escolha {{label:Training.Tactics}}, {{label:Training.Positional}}, {{label:Training.Mixed}} ou {{label:Training.Mistakes}} no menu de modo. Um problema posicional resolve-se com exatamente um lance.
- Em {{label:Training.Mixed}}, decida primeiro se o problema é tático ou posicional. Um palpite errado torna a tentativa incorreta. {{label:Training.Settings.PositionalPercentage}} nas definições define quantos problemas mistos são posicionais.
- Três modos treinam ver o tabuleiro de cabeça. O que é preciso está no painel por baixo da coluna de treino, onde o motor aparece depois de submeter.
  - {{label:Training.PreMoves}}: o painel lista os últimos lances jogados, mas o tabuleiro mostra ainda a posição anterior. Resolva a posição a que eles levam.
  - {{label:Training.Pieceless}}: o tabuleiro está vazio e o painel lista as peças. {{label:Training.ShowPieces}} mostra-as.
  - {{label:Training.OpeningBlunder}}: um lance da lista {{label:Training.OpeningMoves}} foi um erro do adversário. Selecione-o e depois introduza a refutação. Com {{label:Training.ShowOpeningMoves}}, o tabuleiro acompanha a lista. Com {{label:Training.Opening.All}}, por cima da lista, pode treinar uma só abertura ou variante.
  - Com {{label:Training.Voice.TurnOn}}, no cabeçalho do painel, uma voz lê os lances ou as peças. A tecla `Espaço` inicia-a e coloca-a em pausa. Até introduzir um lance, as setas percorrem a lista.
  - Mostrar as peças ou os lances, ou pedir uma dica, faz com que a tentativa não conte para a classificação.
- Em {{label:Training.Evaluation.Mode}} não joga lances. Estime a avaliação do motor de -5 a +5 com a barra ao lado do tabuleiro ou com o número no painel. Mais é melhor para as brancas. A sua estimativa pode desviar-se 40% do valor real, e sempre 0,7 peões. {{label:Training.Settings.ShowMoves}} não afeta aqui a pontuação.
- Em {{label:Training.Conversion.Mode}} está claramente melhor, em {{label:Training.Resistance.Mode}} está pior. Encontre o lance mais forte. Ambos pedem exatamente um lance, que pode ser até 1 peão pior do que o melhor, e ambos contam para a sua pontuação posicional.
- Depois de um exercício posicional, ou de {{label:Training.Evaluation.Mode}}, {{label:Training.Conversion.Mode}} ou {{label:Training.Resistance.Mode}}, {{label:Training.Explanation.Title}} diz-lhe por palavras porque a solução funciona, se chessriddle.com tiver um texto. Clique no lance ao lado para o ver no tabuleiro. Depois de um problema tático, a explicação só aparece se o seu primeiro lance estava errado ou se escolheu {{label:Training.ShowSolution}} sem introduzir um lance.
- Introduza os lances para ambos os lados no tabuleiro e depois submeta a sua linha.
- Com uma ligação de IA, {{label:Training.CoachFeedback}} permite que o Coach veja os problemas da sua série atual. Ele vê cada variante que enviou e porque falhou um problema. Depois de cada problema pode escrever-lhe uma nota breve: {{label:Training.Note.Title}} após um errado, {{label:Training.Note.Add}} após um resolvido, ou prima `N`. Com {{label:Training.Settings.AskNote}} nas definições, a nota abre-se sozinha quando avança após um problema errado; {{label:TrainingRun.Skip}} avança sem nota. Guardar uma nota não inicia o Coach. O Coach também pode escrever, alterar ou remover uma nota destas quando lho pedir. Quando quiser, peça-lhe que reveja o seu treino de uma semana ou de qualquer outro período: ele recebe os seus resultados ao lado dos do período anterior, todas as suas notas e os problemas que errou. Com a sua conta ChessRiddle ligada, também inclui os problemas que resolveu em chessriddle.com, na aplicação ou no Studio noutro computador. Os duelos classificados também contam, as arenas terminadas aparecem à parte, e o Riddle Streak e os duelos não classificados ficam de fora. Quando o Coach refere um dos seus problemas, clique no número para o abrir num tabuleiro de análise.
- Clique em {{label:Training.Settings.Title}} para escolher {{label:Training.Settings.Difficulty}}, {{label:Training.Settings.Motif}}, {{label:Training.Settings.ShowSolutionLength}}, {{label:Training.Settings.ShowTimer}} e {{label:Training.Settings.TimerMode}}.
- Clique em {{label:Training.Shortcuts.Title}} (ou prima `?`) para ver os atalhos de teclado do treino.

**{{label:Puzzle.Source.Offline}}** usa bases de dados de problemas locais guardadas em [[setting:puzzles-directory]]:
- Abra a lista de bases de dados e escolha {{label:Common.AddNew}} para transferir uma base de problemas do catálogo ou clique em {{label:Puzzle.ChooseLocalFolder}} para escolher uma pasta local.
- Clique em {{label:SideBar.Settings}} (o ícone de engrenagem) para definir {{label:Puzzle.RatingRange}}, filtrar por {{label:Puzzle.Theme}} e ativar ou desativar {{label:Puzzle.Progressive}}, {{label:Puzzle.HideRating}}, {{label:Puzzle.JumpToNextPuzzleImmediately}} e {{label:Puzzle.TrackPuzzleTime}}.
- {{label:Training.ReplyLabel}} ({{label:Training.Reply.Instant}}, {{label:Training.Reply.Normal}} ou {{label:Training.Reply.Slow}}) define quanto tempo o Studio espera depois do seu lance antes de jogar a resposta do adversário. É a mesma definição do separador de finais.
- Remova a base de dados de problemas selecionada com {{label:Puzzle.DeleteDatabase}}.
- Com uma ligação de IA, o seu Coach pessoal pode ler o primeiro resultado de cada problema: os lances jogados, uma dica ou a solução mostrada, e o tempo.

**{{label:Puzzle.Source.Lessons}}** treina como cartões as lições do seu caderno que têm posição:
- O tabuleiro mostra só a posição e o lado a jogar; o título da lição fica oculto até a revelar.
- Pense na posição e depois jogue um lance. O tabuleiro fica então bloqueado até clicar em {{label:LessonTraining.Reveal}}. Uma lição sem linha de lances passa diretamente para {{label:LessonTraining.Reveal}}.
- Depois de revelar vê o título, a sua nota e a linha guardada, com o seu lance como variante, e se o seu lance era o da lição. O tabuleiro fica livre outra vez e o motor arranca.
- Avalie-se com {{label:Board.Practice.Again}}, {{label:Board.Practice.Hard}}, {{label:Board.Practice.Good}} ou {{label:Board.Practice.Easy}}, ou carregue em 1 a 4. As lições que sabe voltam com menos frequência; uma lição avaliada com {{label:Board.Practice.Again}} volta mais tarde na mesma sessão.
- Escolha no topo {{label:LessonTraining.AllGroups}} ou um grupo das suas lições.
