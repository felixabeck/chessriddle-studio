---
id: online-accounts
title: Contas em linha e preparação contra adversários
summary: Adicione contas do Lichess e Chess.com, transfira as suas partidas e associe contas em linha a jogadores da base de dados para estudar as aberturas de um adversário.
source: c1c1f3821a5679bc
---

Faça a gestão das suas contas do Lichess e Chess.com em [[page:accounts]] ({{label:SideBar.Accounts}}).

Para adicionar uma conta:
1. Clique em {{label:Home.Accounts.Add}} em [[page:accounts]].
2. Opcionalmente introduza ou selecione um {{label:Home.Accounts.PlayerName}} para agrupar várias contas sob o mesmo perfil de jogador.
3. Escolha Lichess ou Chess.com em {{label:Home.Accounts.Website}} e introduza o {{label:Home.Accounts.Username}}.
4. Para o Lichess, marque opcionalmente {{label:Home.Accounts.LoginWithBrowser}} para iniciar sessão com OAuth. Iniciar sessão desbloqueia transferências de partidas mais rápidas e os exploradores de aberturas em linha do Lichess no tabuleiro de análise.
5. Clique em {{label:Common.Add}}.

Em cada cartão de conta em [[page:accounts]]:
- Clique em {{label:Home.Accounts.UpdateStats}} para atualizar as suas classificações e estatísticas.
- Clique no botão de transferência para transferir as suas partidas para uma base de dados local (as transferências seguintes obtêm apenas as novas partidas desde a última vez).
- Depois da primeira transferência, o Studio obtém sozinho as suas novas partidas: quando é iniciado, quando regressa à janela dele e a cada meia hora enquanto está aberto.
- No Linux e no macOS, as partidas transferidas ficam num ficheiro PGN que a primeira transferência cria na pasta {{label:Library.Folders.OnlineGames}} de [[page:library]].
- Clique em {{label:Home.Accounts.RemoveAccount}} para remover a conta.
- Depois de transferir as partidas, o lado direito de [[page:accounts]] mostra as suas estatísticas pessoais ({{label:Home.Personal.Overview}}, {{label:Home.Personal.Ratings}} e {{label:Home.Personal.Openings}}).

Para estudar as aberturas em linha de um adversário a partir de uma base de dados:
1. Abra uma base de dados em [[page:library]] e mude para o separador {{label:Databases.Card.Players}}.
2. Selecione um jogador para abrir o respetivo cartão de jogador.
3. Clique em {{label:Databases.Opponent.AddShort}} junto ao nome do jogador para associar um ou mais nomes de utilizador do Lichess ou Chess.com a esse jogador.
4. Clique em {{label:Databases.Opponent.Manage}} para filtrar por {{label:Databases.OpeningTree.Since}} e {{label:Databases.Opponent.TimeControls}}, ou para usar {{label:Databases.Opponent.RemoveGames}} ou {{label:Databases.Opponent.Unlink}}.
5. Clique em {{label:Databases.Opponent.Download}} (ou {{label:Databases.Opponent.Update}}) para obter as partidas em linha.
6. Clique em {{label:Databases.OpeningTree.Prepare}} a partir dos separadores do cartão do jogador ({{label:Home.Personal.Preparation}} ou {{label:Home.Personal.Openings}}) para abrir um tabuleiro de análise com as partidas do adversário fixadas no explorador; abra primeiro {{label:Home.Personal.Openings}} para explorar a árvore de aberturas presencial e em linha, filtrar por cor e {{label:Databases.OpeningTree.Since}} e escolher uma linha específica.
