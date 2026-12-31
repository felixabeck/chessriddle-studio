---
id: coach
title: Treinador: as suas partidas e tendências
summary: Analise automaticamente as suas próprias partidas em segundo plano com o motor local, acompanhe indicadores entre partidas e abra análises guardadas sem voltar a analisar.
source: 3f71943342a1c917
---

Abra [[page:coach]] ({{label:SideBar.Coach}}) a partir da ligação fixada no cabeçalho para rever as suas próprias partidas e acompanhar padrões entre elas. A revisão corre localmente com o seu próprio motor de xadrez, e as suas partidas e revisões ficam neste computador. Algo vai para um fornecedor de IA só quando usa uma ligação de IA. O tópico «Coach e ligações de IA» indica o que é enviado.

Numa janela mais pequena, {{label:Coach.Section.MyGames}} tem três separadores: {{label:Coach.Insights.Title}}, {{label:Coach.Games.Title}} e {{label:Coach.Games.SetupTab}}. Uma janela larga mostra tudo lado a lado.

Em {{label:Coach.YourGames.Title}}, o Studio combina as suas contas ligadas do Lichess, Chess.com ou pseudónimos em [[page:accounts]] com os nomes de jogador adicionados através de {{label:Coach.YourGames.AddName}}. As coleções e bases de dados das contas são incluídas automaticamente; qualquer outra coleção ou base de dados da biblioteca pode ser ativada ou desativada como fonte. Uma partida conta como sua quando exatamente um dos jogadores corresponde a um dos seus nomes, e as partidas sem correspondência mostram um aviso para adicionar outro nome.

Em {{label:Coach.Status.Title}}, a análise em segundo plano está ativa por predefinição e analisa uma partida de cada vez enquanto o Studio estiver aberto:
- Escolha um motor local em [[page:engines]] ({{label:SideBar.Engines}}) se ainda não tiver nenhum instalado.
- A análise em segundo plano faz pausa automaticamente enquanto executa um relatório manual. Também pode usar {{label:Coach.Status.Pause}} e {{label:Coach.Status.Resume}} em qualquer altura.
- Desative a análise automática com [[setting:background-review-enabled]] ({{label:Settings.BackgroundReview.Enabled}}), aqui ou em [[settings-category:analysis]].
- Por predefinição, o Studio analisa partidas dos últimos 12 meses, das mais recentes para as mais antigas. Ative [[setting:background-review-include-older]] ({{label:Settings.BackgroundReview.IncludeOlder}}) para incluir também partidas mais antigas.
- [[setting:background-review-strength]] define quanto tempo o motor calcula cada posição: {{label:Settings.BackgroundReview.Strength.Quick}} ou {{label:Settings.BackgroundReview.Strength.Own}}, com o limite que escolheu por último para um relatório. Aplica-se às partidas analisadas a partir daí; uma análise mais forte demora mais.

O Coach pode verificar o seu repertório com o ChessDB, uma base de dados pública de posições avaliadas. Peça-lho e diga que repertório deve verificar e a partir de que perda um lance é importante para si. O Studio consulta então o ChessDB em segundo plano sobre cada posição em que é a sua vez de jogar, cerca de uma por segundo. Da primeira vez mostra-lhe o que é enviado, e nada é enviado antes de aceitar. Uma linha no painel do Coach e nesta página mostra como vai a verificação, com {{label:Coach.Status.Pause}} e {{label:Common.Stop}}. Depois pergunte ao Coach o que encontrou: ele indica os lances com ligações para as posições e pode pedir ao seu motor que veja os casos sérios. Diga-lhe que lances joga de propósito: só voltam quando a avaliação deles piora claramente.

O Coach pode pedir ao seu motor que veja qualquer posição, em todas as páginas. Também pode realizar sozinho uma tarefa grande, por exemplo traduzir os comentários de um repertório inteiro, acrescentar explicações ou acrescentar variantes a muitas partidas. Peça-lho na conversa e diga a que capítulos ou partidas se refere. O Coach inicia então uma tarefa: enquanto o Studio está aberto, trabalha em segundo plano um capítulo ou uma partida após outra, e não precisa de lhe pedir que continue. A tarefa altera apenas esses capítulos e partidas, apenas da forma que pediu, e nunca os lances jogados. Uma linha no painel do Coach e nesta página mostra como vai a tarefa, com {{label:Coach.Status.Pause}}, {{label:Coach.Status.Resume}} e {{label:Common.Stop}}. Após um reinício, a tarefa continua. Um capítulo ou uma partida com alterações por guardar espera até as guardar, e a sua própria utilização do motor tem prioridade. Quando é atingido o limite do seu plano de IA, a tarefa fica em pausa e mantém o seu lugar. No fim, a linha indica o que foi deixado de fora. Quando a tarefa está em pausa ou terminou, {{label:Coach.Notebook.Changes.Action.UndoAll}} reverte o que ela alterou, exceto nos capítulos e partidas entretanto alterados de novo.

Em {{label:Coach.Insights.Title}}, filtre por janela (últimas 30 partidas, últimas 100 partidas ou últimos 12 meses), controlo de tempo e cor para ver:
- Precisão global e precisão por fase da partida (abertura, meio-jogo e final).
- Erros por partida por tipo e por fase.
- Com que frequência as partidas têm tempos de relógio, entram em apuro de tempo e têm erros cometidos em apuro de tempo.
- Com que frequência saiu primeiro do seu repertório e os pontos de desvio mais frequentes. Clique num ponto de desvio para mostrar essa posição no seu repertório ou abrir uma das partidas que se desviaram aí. O tabuleiro mostra a posição antes do lance que se desvia.

São necessárias pelo menos 5 partidas analisadas correspondentes para apresentar números, e as alterações face à janela anterior aparecem quando ambas têm partidas suficientes. Classificações, taxas de vitória e resultados das partidas não são mostrados nas tendências.

Em {{label:Coach.Games.Title}}, o Studio lista até 50 das suas partidas analisadas mais recentes. Clique numa linha para abrir a partida no tabuleiro de análise com o separador {{label:Board.Analysis.Report}} em primeiro plano.

Sempre que abre uma partida cujos lances correspondem a uma análise guardada, a análise abre-se sozinha, sem voltar a executar o motor: {{label:Board.Analysis.Report}} mostra-a, e as avaliações e os sinais de lances aparecem na notação de acordo com a sua escolha em [[setting:review-marks]]. É apenas mostrada, nunca guardada na partida, e os seus próprios sinais mantêm-se.
