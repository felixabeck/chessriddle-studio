---
id: repertoires
title: Repertórios de aberturas
summary: Crie um repertório, mantenha-o em ficheiros ou como uma única árvore, importe e adicione linhas, dê nome a posições e trabalhe uma parte, construa cobertura face a uma base de referência, pratique com repetição espaçada, mantenha várias respostas suas numa mesma posição e acompanhe variantes abertas, transposições e marcas de revisão.
source: 9f6c355cc196d048
---

Os repertórios são ficheiros PGN do tipo Repertório que adicionam o separador {{label:Board.Tabs.Practice}} ao tabuleiro de análise.

Para criar um repertório, abra [[page:new-tab]] e clique em {{label:Home.Card.NewRepertoire.Title}} (ou crie um ficheiro de repertório em [[page:library]]). Introduza um {{label:Common.Name}}, escolha {{label:Common.WHITE}} ou {{label:Common.BLACK}}, selecione ou cole opcionalmente um PGN em {{label:Home.Card.NewRepertoire.FromPgn}} e clique em {{label:Common.Create}}. Também pode importar um PGN em {{label:Home.Card.ImportGame.Title}} com {{label:Import.SaveToCollection}} ativado e tipo de ficheiro {{label:Files.FileType.Repertoire}}.

Construa o seu repertório em {{label:Board.Tabs.Practice}} -> {{label:Board.Practice.Build}}:
- Clique em {{label:Board.Practice.Build.ImportPgn}} para fundir um ficheiro PGN ou partidas coladas no repertório aberto (funciona com ou sem base de referência).
- Defina uma {{label:Databases.Settings.ReferenceDatabase}} em [[page:library]] para que o construtor mostre frequências de lances e cobertura.
- Num repertório vazio, pode começar por um dos modelos integrados em {{label:Board.Practice.Build.Presets}} ou introduzir lances no tabuleiro.
- Defina a posição inicial do seu repertório com {{label:Board.Practice.Build.SetAsStart}} (ou clique com o botão direito num lance da notação e escolha {{label:Menu.MarkAsStart}}). O treino passa então a abranger apenas as linhas abaixo dessa posição. Um repertório mantido como uma única árvore não pede um início: contém todo o seu repertório, e {{label:Board.Practice.Build.TrainPart}} treina antes uma parte dele.
- Clique nos lances em {{label:Board.Practice.Build.OpponentMoves}} ou {{label:Board.Practice.Build.YourResponse}} para adicionar ou seguir linhas. Utilize {{label:Board.Practice.Build.NextGap}} e {{label:Board.Practice.Build.BiggestGap}} para saltar para respostas do adversário ainda sem cobertura acima do número mínimo de partidas definido em [[setting:repertoire-depth]].

Pratique o seu repertório em {{label:Board.Tabs.Practice}} -> {{label:Board.Practice.Train}}:
- Clique em {{label:Board.Practice.StartPractice}} para treinar posições pendentes e novas com repetição espaçada, ou em {{label:Board.Practice.PracticeFullRepertoire}} para praticar todas as posições do repertório.
- Jogue o seu lance preparado no tabuleiro. Se ficar bloqueado após um lance errado, clique em {{label:Board.Practice.ShowMove}}.
- Inspecione todos os cartões com {{label:Board.Practice.ShowAll}}, consulte o histórico com {{label:Board.Practice.ShowLogs}} ou reponha o progresso com {{label:Common.Reset}}.
- Os repertórios com cartões por rever também aparecem em {{label:Home.Library.Due}} em [[page:new-tab]].
- Configure a classificação por repetição espaçada e os limites de novos cartões em [[settings-category:repertoire]] ([[setting:practice-grading]], [[setting:practice-new-per-session]]).

Na notação do tabuleiro de análise:
- Uma linha secundária com apenas um lance é destacada com uma moldura tracejada como {{label:Notation.OpenVariation}} para identificar ramos inacabados. Prima o atalho {{label:Settings.Keybinds.Actions.NEXT_OPEN_VARIATION}} para saltar para a próxima.
- Quando uma posição aparece noutro ramo do mesmo repertório, surge um ícone {{label:Notation.Transposition}} junto ao lance; clique nele para saltar para o outro ramo.
- Quando um PGN importado contém uma resposta diferente para o seu lado, o lance importado é acrescentado como variante e assinalado como {{label:Notation.ReviewMove}}. Mantenha-o (ver abaixo) ou clique com o botão direito no lance e escolha {{label:Menu.MarkAsReviewed}} para limpar a marca.

Várias respostas suas:
- Um repertório contém frequentemente mais do que uma resposta sua numa posição, por exemplo duas respostas preparadas para que os adversários não se possam preparar contra apenas uma. Isso é normal. O treino pede o lance principal (o primeiro) e também aceita cada lance que mantiver ao lado dele.
- A linha de estatísticas da árvore mostra quantas posições têm várias respostas suas e quantas dessas respostas o treino ainda não aceita. Clique nesse número para ir para o próximo lance desse tipo. Com o cursor sobre ele, {{label:TreeStats.KeepThisMove}} mantém-no; «Manter todas» mantém todos esses lances na parte que está a ver (a parte mostrada com {{label:Notation.Focus.ShowLinesFromHere}}, caso contrário todo o repertório), num único passo que pode anular.
- Também pode clicar com o botão direito numa resposta e escolher {{label:Notation.KeepBoth}}; {{label:Notation.StopKeepingBoth}} anula essa escolha.
- Uma resposta que assinalou como erro (?, ?? ou ?!) é uma linha de «porque não este lance»: nunca é contada aqui e nunca é mantida para si.
- O treino pergunta uma posição onde ela aparece pela primeira vez no repertório. Uma resposta que só aparece onde a mesma posição regressa após outros lances não é contada, porque o treino nunca pergunta aí.

Um repertório como uma única árvore:
- Um repertório pode ser mantido de duas formas: em ficheiros com capítulos (uma partida por capítulo) ou como uma única árvore num só ficheiro que guarda todas as linhas, comentários e marcas. Ambos funcionam da mesma maneira no tabuleiro: a prática, a cobertura, a preparação contra adversários e o Coach leem-nos por igual.
- Para criar uma árvore a partir dos seus ficheiros, abra [[page:library]], selecione a pasta que os contém (ou não selecione nada, para os ficheiros que estão na própria Biblioteca) e clique em {{label:Repertoire.Combine.Action}}. Assinale os ficheiros, dê um nome e uma cor ao novo repertório e clique em {{label:Repertoire.Combine.Submit}}.
- A combinação cria um ficheiro novo. Os seus ficheiros originais não são alterados, movidos nem eliminados, e ambos os formatos existem lado a lado.
- Nada os mantém em sincronia: uma edição no repertório combinado não chega aos ficheiros, e uma edição num ficheiro não chega ao repertório combinado. Um repertório combinado não pode voltar a ser dividido em ficheiros.
- A árvore começa na posição inicial. Os capítulos da outra cor são ignorados; um capítulo que começa noutra posição é encaixado onde essa posição ocorre ou assinalado como não colocado.
- Os títulos dos capítulos e os nomes dos ficheiros tornam-se nomes de posições (ver abaixo). O título de um capítulo fica no lance em que esse capítulo se separa dos restantes capítulos, uma vez para todos os capítulos com o mesmo título. O nome de um ficheiro fica na posição partilhada pelos seus capítulos, mas nunca numa posição por onde também passem capítulos de outro ficheiro, como 1. e4; o texto com que todos os nomes de ficheiros começam («Brancas_») é omitido. Os nomes são uma primeira sugestão: mude o nome ou remova qualquer um deles.
- O comentário de um capítulo antes do seu primeiro lance fica na posição com o nome desse capítulo, e não no início de toda a árvore.
- O progresso de prática é transferido: cada posição mantém o agendamento da cópia que reviu mais recentemente. O histórico de revisões não é copiado. Enquanto os ficheiros antigos também existirem, o treino e a preparação contam essas posições duas vezes, até os remover por si.
- Quando dois ficheiros jogam respostas suas diferentes na mesma posição, ambas ficam, e a resposta que um ficheiro treinava é mantida, para que o treino aceite cada uma delas como antes. Uma resposta que no respetivo ficheiro era apenas uma linha secundária continua a ser uma linha secundária, tal como estava. A combinação não assinala nada para rever.
- Um relatório final lista os capítulos combinados, as linhas, as respostas mantidas, as posições com várias respostas, os nomes criados, os capítulos ignorados ou não colocados e o progresso transferido.
- Um repertório mantido como uma única árvore não aceita uma segunda partida: o respetivo tabuleiro não disponibiliza {{label:Board.Action.AddGame}}, e {{label:Databases.NewGame}} ou {{label:Board.Database.Save}} para o seu ficheiro é recusado. Em [[page:library]], o cartão lista as suas posições com nome; clique numa para abrir a árvore aí.

Para trazer linhas para um repertório a partir de qualquer tabuleiro de análise, escolha {{label:Repertoire.AddLines.Action}} no menu {{label:Board.Action.More}} do tabuleiro. Escolha o repertório e, num repertório com capítulos, o capítulo. Os lances, comentários e marcas do tabuleiro são fundidos, e uma resposta sua que difira da do repertório é assinalada para rever, porque ainda não indicou que pertence aí; mantenha-a com {{label:TreeStats.KeepThisMove}} ou {{label:Notation.KeepBoth}}. Nada é escrito enquanto um separador aberto dessa partida do repertório tiver alterações por guardar ou um conflito, quando a posição inicial do tabuleiro não ocorrer no repertório ou quando não houver nada novo; se o repertório mudar enquanto as linhas estão a ser adicionadas, nada é escrito e pode tentar novamente. Um separador aberto do repertório sem alterações por guardar mostra as novas linhas por si só.

Posições com nome e uma parte da árvore:
- Clique com o botão direito num lance da notação e escolha {{label:Notation.Name.NamePosition}} para dar nome à posição que atinge, por exemplo «Najdorf». {{label:Notation.Name.Rename}} e {{label:Notation.Name.Remove}} mudam ou removem um nome.
- {{label:Board.Tabs.Practice}} -> {{label:Board.Practice.Build}} lista as {{label:Board.Practice.Build.NamedPositions}} pela ordem da árvore com as respetivas linhas e cartões pendentes, e a lista de lances mostra uma coluna {{label:Board.Practice.Build.Lines}}. Clique numa posição com nome para ir até lá e mostrar apenas essa parte; {{label:Board.Practice.Build.TrainPart}} no respetivo menu treina só essa parte.
- Clique com o botão direito num lance e escolha {{label:Notation.Focus.ShowLinesFromHere}} para mostrar apenas a parte abaixo dele: os lances que conduzem até aí aparecem numa só linha simples com os seus comentários, seguidos de tudo o que está abaixo. {{label:Notation.Focus.ShowWhole}} no cabeçalho da notação volta a mostrar toda a árvore.
- Quando há mais de 400 lances visíveis, uma posição com nome abre recolhida numa única linha com o nome e o número de linhas; clique na linha para a expandir.
- Enquanto apenas uma parte é mostrada, {{label:Board.Practice.Train}} conta e treina apenas os cartões dessa parte.

Limites de uma árvore grande:
- A sincronização da Biblioteca envia um repertório combinado como qualquer outro ficheiro. O site aceita no máximo 20 000 lances por partida, 40 variantes encadeadas e 5 MB por ficheiro, e não mostra nomes de posições nem recolha.
- O Coach lê no máximo cerca de 8 KB do repertório abaixo da posição sobre a qual pergunta. Perto do início de uma árvore grande isso é apenas uma parte, e o Coach é avisado disso.
- Uma árvore aberta também é guardada no armazenamento de sessão da aplicação. Uma árvore perto de 100 000 lances pode exceder esse armazenamento; a aplicação avisa nesse caso e o ficheiro em si permanece guardado.
