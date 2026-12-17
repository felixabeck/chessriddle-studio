---
id: puzzles
title: Problemas e treino tático
summary: Resolva tática com o treino em linha ChessRiddle ou com bases de dados de problemas offline.
source: 0e6e3d2fa47c998e
---

Para começar a resolver problemas, abra [[page:new-tab]] e clique em {{label:Home.Card.Puzzle.Title}}.

Quando o treino ChessRiddle estiver disponível, pode alternar entre {{label:Puzzle.Source.ChessRiddle}} e {{label:Puzzle.Source.Offline}} usando o seletor de fonte no topo do painel de problemas (ou clicar em {{label:Puzzle.Source.UseOffline}} para ir diretamente para os problemas offline). O seletor também oferece {{label:Puzzle.Source.Lessons}} e aparece mesmo quando o treino ChessRiddle não está disponível.

**{{label:Puzzle.Source.ChessRiddle}}** requer uma conta ChessRiddle ligada (pode ligá-la diretamente a partir do painel de problemas ou em [[page:accounts]]):
- Escolha {{label:Training.Tactics}}, {{label:Training.Positional}}, {{label:Training.Mixed}} ou {{label:Training.Mistakes}} no menu de modo. Um problema posicional resolve-se com exatamente um lance.
- Em {{label:Training.Mixed}}, decida primeiro se o problema é tático ou posicional. Um palpite errado torna a tentativa incorreta. {{label:Training.Settings.PositionalPercentage}} nas definições define quantos problemas mistos são posicionais.
- Introduza os lances para ambos os lados no tabuleiro e depois submeta a sua linha.
- Com uma ligação de IA, {{label:Training.CoachFeedback}} permite que o Coach veja os problemas da sua série atual. Ele vê cada variante que enviou e porque falhou um problema. Depois de um problema errado, {{label:Training.Note.Title}} mesmo ao lado aceita uma nota breve para ele, se quiser. Quando o Coach refere um dos seus problemas, clique no número para o abrir num tabuleiro de análise.
- Clique em {{label:Training.Settings.Title}} para escolher {{label:Training.Settings.Difficulty}}, {{label:Training.Settings.Motif}}, {{label:Training.Settings.ShowSolutionLength}}, {{label:Training.Settings.ShowTimer}} e {{label:Training.Settings.TimerMode}}.
- Clique em {{label:Training.Shortcuts.Title}} (ou prima `?`) para ver os atalhos de teclado do treino.

**{{label:Puzzle.Source.Offline}}** usa bases de dados de problemas locais guardadas em [[setting:puzzles-directory]]:
- Abra a lista de bases de dados e escolha {{label:Common.AddNew}} para transferir uma base de problemas do catálogo ou clique em {{label:Puzzle.ChooseLocalFolder}} para escolher uma pasta local.
- Clique em {{label:SideBar.Settings}} (o ícone de engrenagem) para definir {{label:Puzzle.RatingRange}}, filtrar por {{label:Puzzle.Theme}} e ativar ou desativar {{label:Puzzle.Progressive}}, {{label:Puzzle.HideRating}}, {{label:Puzzle.JumpToNextPuzzleImmediately}} e {{label:Puzzle.TrackPuzzleTime}}.
- {{label:Training.ReplyLabel}} ({{label:Training.Reply.Instant}}, {{label:Training.Reply.Normal}} ou {{label:Training.Reply.Slow}}) define quanto tempo o Studio espera depois do seu lance antes de jogar a resposta do adversário. É a mesma definição do separador de finais.
- Remova a base de dados de problemas selecionada com {{label:Puzzle.DeleteDatabase}}.

**{{label:Puzzle.Source.Lessons}}** treina como cartões as lições do seu caderno que têm posição:
- O tabuleiro mostra só a posição e o lado a jogar; o título da lição fica oculto até a revelar.
- Pense na posição e depois jogue um lance. O tabuleiro fica então bloqueado até clicar em {{label:LessonTraining.Reveal}}. Uma lição sem linha de lances passa diretamente para {{label:LessonTraining.Reveal}}.
- Depois de revelar vê o título, a sua nota e a linha guardada, com o seu lance como variante, e se o seu lance era o da lição. O tabuleiro fica livre outra vez e o motor arranca.
- Avalie-se com {{label:Board.Practice.Again}}, {{label:Board.Practice.Hard}}, {{label:Board.Practice.Good}} ou {{label:Board.Practice.Easy}}, ou carregue em 1 a 4. As lições que sabe voltam com menos frequência; uma lição avaliada com {{label:Board.Practice.Again}} volta mais tarde na mesma sessão.
- Escolha no topo {{label:LessonTraining.AllGroups}} ou um grupo das suas lições.
