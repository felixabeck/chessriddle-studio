---
id: library-and-files
title: Ficheiros e Biblioteca
summary: Configure uma pasta de trabalho, crie e organize ficheiros PGN, abra e guarde partidas e faça a gestão do lixo.
source: 562e4aeca7da4565
---

[[page:library]] ({{label:SideBar.Library}}) reúne os ficheiros PGN da sua área de trabalho (partidas, repertórios, torneios, problemas e outros ficheiros) e as suas bases de dados de partidas.

Antes de criar ficheiros, escolha uma pasta de trabalho. Se ainda não existir nenhuma pasta definida, clique em {{label:Files.ChooseFolder}} em [[page:library]], ou configure [[setting:files-directory]] ({{label:Settings.Directories.Files}}) em [[settings-category:directories]].

Em [[page:library]]:
- Clique em {{label:Files.CreateFile}} para criar um novo ficheiro PGN ou em {{label:Library.NewFolder}} -> {{label:Library.NewFolder.InFiles}} para organizar ficheiros em subpastas.
- Utilize o campo {{label:Common.Search}} e a lista {{label:Files.FileType}} para filtrar por tipo de ficheiro ou {{label:Library.GamesDatabase}}.
- Selecione um ficheiro para pré-visualizar as respetivas partidas (a pré-visualização pode ocultar os lances com o botão do olho, [[setting:hide-preview-moves]]), abri-lo no tabuleiro de análise ou usar {{label:Board.Action.More}} (⋯) -> {{label:Files.Rename}}, {{label:Files.Move}} e {{label:Common.Delete}}.
- {{label:Board.Action.More}} (⋯) -> {{label:Databases.Settings.ExportPGN}} na pré-visualização de um ficheiro guarda uma cópia idêntica do ficheiro, por exemplo um repertório com todas as variantes, no local que escolher.
- Nas partidas descarregadas das suas contas e noutros ficheiros PGN com índice de pesquisa, {{label:Collections.SearchGames}} mostra as mesmas partidas na vista de base de dados, com filtros e estatísticas de jogadores e aberturas. Um duplo clique num destes ficheiros na lista abre a mesma vista. O ficheiro PGN continua a ser o original: as alterações que aí fizer são guardadas nele.
- Arraste um ficheiro PGN ou uma única partida para uma base de dados para os copiar. Largue ficheiros PGN do gestor de ficheiros numa base de dados para os importar, ou em qualquer outro local para os abrir como separadores de tabuleiro.
- {{label:Library.NewFolder}} -> {{label:Library.NewFolder.InDatabases}} cria uma pasta para as suas bases de dados. Arraste bases de dados e pastas para ela ou use {{label:Files.Move}}. As pastas são pastas reais dentro da sua pasta de bases de dados. As novas transferências das suas próprias partidas em linha vão para {{label:Library.Folders.OnlineGames}} e as partidas de um adversário para {{label:Library.Folders.Opponents}}; pode movê-las para onde quiser.

Enquanto edita um ficheiro no tabuleiro de análise:
- Guarde as alterações com o botão guardar na barra superior do tabuleiro (apresentado quando a gravação automática está desativada, indisponível ou falhou), {{label:Menu.File}} -> {{label:Common.Save}}, ou o atalho {{label:Settings.Keybinds.Actions.SAVE_FILE}}.
- Ative [[setting:auto-save]] ({{label:Settings.AutoSave}}) para gravar automaticamente as alterações nos ficheiros abertos.
- Utilize {{label:Menu.File}} -> {{label:Board.Database.Save}} (ou {{label:Board.Action.More}} -> {{label:Board.Database.Save}} na barra superior do tabuleiro) para guardar a partida atual noutro ficheiro da biblioteca ou base de dados.

Mover um ficheiro para {{label:Files.Trash}} não o elimina permanentemente de imediato. Pode clicar logo em {{label:Common.Undo}} no aviso, ou deslocar-se até à secção {{label:Files.Trash}} em [[page:library]] para {{label:Files.Restore}} um ficheiro, usar {{label:Files.DeletePermanently}} ou {{label:Files.EmptyTrash}}.

Quando a sua conta ChessRiddle estiver ligada, clique em {{label:Library.Sync.Action}} em [[page:library]] para sincronizar os ficheiros PGN e bases de dados de partidas selecionados com a sua biblioteca privada no ChessRiddle (até 100 ficheiros, 5 MB, 40 000 lances e 5 000 partidas por ficheiro). As edições, alterações de nome, desseleções e eliminações são atualizadas automaticamente; os históricos de partidas transferidos permanecem locais. Ao desligar a sincronização, pode manter ou remover os ficheiros sincronizados no ChessRiddle. Para usares os teus ficheiros noutro computador, inicia sessão lá com a mesma conta e ativa a sincronização; os ficheiros dos teus outros dispositivos aparecem na janela de sincronização e {{label:Library.Sync.Remote.Get}} transfere-os. A partir daí, as alterações num dispositivo chegam aos outros, e o Studio verifica o ChessRiddle a cada minuto. Se um ficheiro foi alterado em dois dispositivos, ou se o teu dispositivo e o ChessRiddle têm ficheiros com o mesmo nome mas conteúdo diferente, o Studio pergunta que versão manter: {{label:Library.Sync.Conflict.UseWebsite}}, {{label:Library.Sync.Conflict.KeepMine}} ou {{label:Library.Sync.Conflict.KeepBoth}}. Se escolheres outra pasta de bases de dados e houver bases sincronizadas que não estão nela, a sincronização das bases fica em pausa e o Studio pergunta o que fazer às cópias no ChessRiddle: {{label:Library.Sync.DatabaseFolder.Keep}} ou {{label:Library.Sync.DatabaseFolder.Remove}}. O site continua só de leitura.
