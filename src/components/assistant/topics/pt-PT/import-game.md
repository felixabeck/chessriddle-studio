---
id: import-game
title: Importar uma partida
summary: Importe uma partida a partir de um ficheiro PGN, texto PGN colado, um URL do Lichess ou Chess.com, uma posição FEN ou fotografias ou digitalizações PDF de uma folha de partida manuscrita.
source: f2983c794738c0f6
---

Para importar uma partida ou posição, abra [[page:new-tab]] e clique em {{label:Home.Card.ImportGame.Button}} para abrir a janela {{label:Home.Card.ImportGame.Title}}. Também pode abrir um ficheiro PGN diretamente através de {{label:Menu.File}} -> {{label:Menu.File.OpenFile}} (ou do atalho {{label:Settings.Keybinds.Actions.OPEN_FILE}}). Quando as funcionalidades de IA estão disponíveis, também pode ir diretamente para a leitura de uma folha de anotação: clique em {{label:Import.PhotoGame}} ao lado de {{label:Databases.NewGame}} nos detalhes de uma base de dados em [[page:library]], ou escolha {{label:Menu.File}} -> {{label:Menu.File.GameFromPhoto}} (ou o atalho {{label:Settings.Keybinds.Actions.PHOTO_GAME}}).

Na janela {{label:Home.Card.ImportGame.Title}}, escolha uma das opções:
- **PGN**: selecione um {{label:Common.PGNFile}} do seu computador ou cole texto em {{label:Common.PGNGame}}. Marque {{label:Import.SaveToCollection}} para guardar uma cópia na sua pasta de trabalho em [[page:library]], depois introduza um {{label:Common.Name}} e escolha um {{label:Files.FileType}}.
- **{{label:Import.Online}}**: cole um {{label:Import.GameURL}} do Lichess ou do Chess.com para obter a partida e abri-la num tabuleiro de análise.
- **FEN**: cole uma sequência FEN para abrir um tabuleiro de análise a partir dessa posição.
- **{{label:Import.FromPhoto}}** (quando as funcionalidades de IA estão disponíveis): transcreva de 1 a 4 fotografias ou páginas PDF de uma folha de partida manuscrita para uma nova partida. Requer pelo menos uma ligação de IA em [[settings-category:coach]] ({{label:Settings.AI}}).

Para PGN, {{label:Import.Online}} e FEN, clique em {{label:Home.Card.ImportGame.Button}} para carregar a partida no separador atual.

Para importar com **{{label:Import.FromPhoto}}**:
- Adicione até 4 fotografias JPEG, PNG ou WebP ou páginas PDF através de {{label:Scoresheet.Intake.ChoosePhotos}}, {{label:Scoresheet.Intake.PasteFromClipboard}} (ou Ctrl+V / Cmd+V com o painel aberto) ou arrastando e largando as fotografias ou ficheiros PDF no painel aberto. Colar só funciona com fotografias. Cada página PDF conta como uma fotografia; de um PDF mais longo são usadas as primeiras páginas.
- Escolha a ligação de IA e um modelo compatível com imagens no botão do modelo ou em [[setting:coach-model]] ({{label:Settings.Coach.Model}}).
- Clique em {{label:Scoresheet.Read.Button}} para iniciar. Antes da primeira leitura numa ligação, {{label:Scoresheet.Notice.Title}} explica que as fotografias selecionadas (incluindo os nomes dos jogadores e tudo o que estiver escrito na folha) são enviadas para esse fornecedor, os metadados como a localização da câmara são removidos primeiro e nenhuns outros dados são enviados.
- O Studio verifica cada lance segundo as regras padrão do xadrez a partir da posição inicial e abre a partida num novo separador de análise não guardado com o painel {{label:Board.Tabs.Photo}} ao lado do tabuleiro.
- Os tempos de relógio escritos ao lado dos lances também são lidos e aparecem após cada lance na notação. Se a folha indicar um ritmo de jogo, o Studio preenche-o. Durante a revisão, o painel {{label:Board.Tabs.Photo}} mostra o {{label:GameInfo.TimeControl}} da partida; o ritmo que escolher aí também é usado na próxima folha que não indique nenhum.
- Para completar os nomes e as classificações dos jogadores, clica em {{label:Scoresheet.Players.FindInFide}} ao lado de um nome em {{label:Scoresheet.Players}} no painel {{label:Board.Tabs.Photo}}. Corrige o nome no campo de pesquisa se a folha tiver sido mal lida e depois clica em {{label:Databases.FIDE.UseForGame}} no jogador certo: o Studio escreve o nome com a grafia da FIDE, memoriza o ID FIDE do jogador e preenche um Elo vazio com a classificação FIDE do mês da partida. Um Elo que a partida já tenha é mantido.
- Os lances duvidosos ou corrigidos ficam marcados como incertos na notação. Percorra-os no painel {{label:Board.Tabs.Photo}} e clique em {{label:Scoresheet.MarkAsChecked}} à medida que confirma cada lance. Se corrigir um lance a meio ou prosseguir após uma paragem, clique em {{label:Scoresheet.ContinueWithSheet}} para reproduzir os lances legais seguintes da folha. As marcas mantêm-se até cada lance ser corrigido ou marcado como verificado, e o painel {{label:Board.Tabs.Photo}} pode ser arrastado para fora dos separadores e colocado como os outros painéis.
- Guarde a partida num ficheiro ou base de dados através do fluxo normal ({{label:Menu.File}} -> {{label:Common.Save}}, o botão guardar ou {{label:Board.Database.Save}}). Uma partida iniciada com {{label:Import.PhotoGame}} numa base de dados é guardada diretamente nessa base de dados.
- O Studio guarda as fotografias neste computador assim que a partida é importada. Quando guarda a partida num ficheiro PGN ou numa base de dados, esta mantém uma referência para elas, pelo que o painel {{label:Board.Tabs.Photo}} volta a mostrá-las sempre que a partida for aberta. As fotografias nunca são carregadas e a sincronização da biblioteca não as envia.
- Se uma fotografia não estiver neste computador (por exemplo, um ficheiro PGN copiado de outro computador), o painel indica-o e {{label:Scoresheet.LoadPhotoAgain}} volta a anexá-la sem a enviar para lado nenhum.
- As fotografias que deixarem de ser referenciadas por qualquer partida conhecida pelo Studio são removidas passado um dia, pelo que uma partida copiada para fora do Studio mantém apenas uma referência às suas fotografias.
