---
id: repertoires
title: Repertórios de aberturas
summary: Crie um repertório, mantenha-o em ficheiros ou como uma única árvore, importe e adicione linhas, dê nome a posições e trabalhe uma parte, construa cobertura face a uma base de referência, pratique com repetição espaçada, mantenha várias respostas suas numa mesma posição e acompanhe variantes abertas e transposições. As listas mostram as linhas abaixo de uma posição e as posições com vários lances seus.
source: 154e534740fc4152
---

Os repertórios são ficheiros PGN do tipo Repertório que acrescentam os separadores {{label:Board.Tabs.Repertoire}} e {{label:Board.Tabs.Practice}} ao tabuleiro de análise. O tabuleiro de um repertório abre em {{label:Board.Tabs.Repertoire}}.

Para criar um repertório, abra [[page:new-tab]] e clique em {{label:Home.Card.NewRepertoire.Title}} (ou crie um ficheiro de repertório em [[page:library]]). Introduza um {{label:Common.Name}}, escolha {{label:Common.WHITE}} ou {{label:Common.BLACK}}, selecione ou cole opcionalmente um PGN em {{label:Home.Card.NewRepertoire.FromPgn}} e clique em {{label:Common.Create}}. Também pode importar um PGN em {{label:Home.Card.ImportGame.Title}} com {{label:Import.SaveToCollection}} ativado e tipo de ficheiro {{label:Files.FileType.Repertoire}}.

Constrói o teu repertório no separador {{label:Board.Tabs.Repertoire}}:
- Clique em {{label:Board.Practice.Build.ImportPgn}} para fundir um ficheiro PGN ou partidas coladas no repertório aberto (funciona com ou sem base de referência).
- Defina uma {{label:Databases.Settings.ReferenceDatabase}} em [[page:library]] para que o construtor mostre frequências de lances e cobertura.
- Num repertório vazio, pode começar por um dos modelos integrados em {{label:Board.Practice.Build.Presets}} ou introduzir lances no tabuleiro.
- Defina a posição inicial do seu repertório com {{label:Board.Practice.Build.SetAsStart}} (ou clique com o botão direito num lance da notação e escolha {{label:Menu.MarkAsStart}}). O treino passa então a abranger apenas as linhas abaixo dessa posição. Um repertório mantido como uma única árvore não pede um início: contém todo o seu repertório, e {{label:Board.Practice.Build.TrainPart}} treina antes uma parte dele.
- A tabela lista cada lance que o teu repertório tem na posição atual, teus e do adversário, também antes e fora do início: o nome quando leva a uma posição com nome, a quota, as partidas e os resultados da base de referência, as linhas abaixo dele e {{label:Board.Practice.Build.YourCoverage}}. Os outros lances da base estão a um clique abaixo da tabela. Clica num lance do teu repertório para o seguires, ou noutro lance para o acrescentares. Usa {{label:Board.Practice.Build.NextGap}} e {{label:Board.Practice.Build.BiggestGap}} para saltar para respostas do adversário não cobertas jogadas em pelo menos o número de partidas definido em {{label:Board.Repertoire.Threshold}} no cabeçalho da tabela (também em [[setting:repertoire-depth]]).

Pratica o teu repertório no separador {{label:Board.Tabs.Practice}}:
- Clique em {{label:Board.Practice.StartPractice}} para treinar posições pendentes e novas com repetição espaçada, ou em {{label:Board.Practice.PracticeFullRepertoire}} para praticar todas as posições do repertório.
- Jogue o seu lance preparado no tabuleiro. Se ficar bloqueado após um lance errado, clique em {{label:Board.Practice.ShowMove}}.
- Inspecione todos os cartões com {{label:Board.Practice.ShowAll}}, consulte o histórico com {{label:Board.Practice.ShowLogs}} ou reponha o progresso com {{label:Common.Reset}}.
- Os repertórios com cartões por rever também aparecem em {{label:Home.Library.Due}} em [[page:new-tab]].
- Configure a classificação por repetição espaçada e os limites de novos cartões em [[settings-category:repertoire]] ([[setting:practice-grading]], [[setting:practice-new-per-session]]).

Na notação do tabuleiro de análise:
- Uma linha secundária com apenas um lance é destacada com uma moldura tracejada como {{label:Notation.OpenVariation}} para identificar ramos inacabados. Prima o atalho {{label:Settings.Keybinds.Actions.NEXT_OPEN_VARIATION}} para saltar para a próxima.
- Quando uma posição aparece noutro ramo do mesmo repertório, surge um ícone {{label:Notation.Transposition}} junto ao lance; clique nele para saltar para o outro ramo.
- No fim de uma linha cuja posição continua noutro ramo, a tecla de seta para a direita continua lá. Enquanto ficares nesse ramo, a tecla de seta para a esquerda leva-te de volta ao fim da linha de onde vieste; depois de um clique noutro sítio, recua pelo outro ramo.

Várias respostas suas:
Um repertório tem muitas vezes mais de uma resposta sua numa posição, por exemplo duas respostas preparadas para que o adversário não se possa preparar contra uma só. É normal: no treino, cada resposta sua que o repertório tem numa posição conta como certa, e o treino continua a partir do lance jogado. Uma posição que vê pela primeira vez ensina a primeira resposta. Para manter um lance no repertório como uma linha que não joga, marque-o como erro (?, ?? ou ?!): o treino conta-o então como errado e nunca o pede.

Listas sobre a árvore:
- {{label:Board.Repertoire.Lines.Open}}, por baixo da tabela do separador {{label:Board.Tabs.Repertoire}}, mostra cada linha abaixo da posição atual, uma por fila: os seus lances numerados a partir daqui, o nome mais profundo que contém e o seu número de lances. O sinal de transposição marca uma linha guardada noutra ordem de lances ou que continua noutro ponto da árvore. Faça duplo clique numa linha, ou prima Enter, para a abrir num novo tabuleiro de análise; as alterações feitas aí não mudam o repertório.
- Clique em linhas para as selecionar (Shift+clique para um intervalo, ou {{label:Board.Repertoire.Lines.SelectAll}}) e elimine-as em conjunto. A confirmação indica quantas linhas e lances são removidos; {{label:Settings.Keybinds.Actions.UNDO}} (`Ctrl/Cmd+Z`) recupera-os. É também assim que remove partidas modelo ou outras linhas que não quer na árvore.
- {{label:Board.Repertoire.Replies.Open}} mostra as posições em que o seu repertório tem mais de um lance seu; os lances marcados com ?, ?? ou ?! não contam. Clique numa posição ou num dos seus lances para ir até lá; a lista continua aberta, por isso pode alterar ou eliminar um lance na notação e continuar. {{label:Board.Repertoire.Replies.Confirm}} apenas oculta uma entrada desta lista: o seu ficheiro e a prática ficam como estão, e a entrada volta a aparecer quando os seus lances mudam. A lista só aparece quando a abre e não conta nada noutro lado.

Um repertório como uma única árvore:
- Um repertório pode ser mantido de duas formas: em ficheiros com capítulos (uma partida por capítulo) ou como uma única árvore num só ficheiro que guarda todas as linhas, comentários e marcas. Ambos funcionam da mesma maneira no tabuleiro: a prática, a cobertura, a preparação contra adversários e o Coach leem-nos por igual.
- Para criar uma árvore a partir dos seus ficheiros, abra [[page:library]], selecione a pasta que os contém (ou não selecione nada, para os ficheiros que estão na própria Biblioteca) e clique em {{label:Repertoire.Combine.Action}}. Assinale os ficheiros, dê um nome e uma cor ao novo repertório e clique em {{label:Repertoire.Combine.Submit}}.
- A combinação cria um ficheiro novo. Os seus ficheiros originais não são alterados, movidos nem eliminados, e ambos os formatos existem lado a lado.
- Nada os mantém em sincronia: uma edição no repertório combinado não chega aos ficheiros, e uma edição num ficheiro não chega ao repertório combinado. Um repertório combinado não pode voltar a ser dividido em ficheiros.
- A árvore começa na posição inicial. Os capítulos da outra cor são ignorados; um capítulo que começa noutra posição é encaixado onde essa posição ocorre ou assinalado como não colocado.
- Os títulos dos capítulos e os nomes dos ficheiros tornam-se nomes de posições (ver abaixo). O título de um capítulo fica no lance em que esse capítulo se separa dos restantes capítulos, uma vez para todos os capítulos com o mesmo título. O nome de um ficheiro fica na posição partilhada pelos seus capítulos, mas nunca numa posição por onde também passem capítulos de outro ficheiro, como 1. e4; o texto com que todos os nomes de ficheiros começam («Brancas_») é omitido. Os nomes são uma primeira sugestão: mude o nome ou remova qualquer um deles.
- O comentário de um capítulo antes do seu primeiro lance fica na posição com o nome desse capítulo, e não no início de toda a árvore.
- O progresso de prática é transferido: cada posição mantém o agendamento da cópia que reviu mais recentemente. O histórico de revisões não é copiado. Enquanto os ficheiros antigos também existirem, o treino e a preparação contam essas posições duas vezes, até os remover por si.
- Quando dois ficheiros jogam respostas suas diferentes na mesma posição, ficam as duas, e o treino aceita cada uma delas.
- Um relatório no fim indica o número de capítulos, linhas e posições com nome, o progresso de treino transferido e os capítulos ignorados ou não colocados, se houver.
- Um repertório mantido como uma única árvore não aceita uma segunda partida: o respetivo tabuleiro não disponibiliza {{label:Board.Action.AddGame}}, e {{label:Databases.NewGame}} ou {{label:Board.Database.Save}} para o seu ficheiro é recusado. Em [[page:library]], o cartão lista as suas posições com nome; clique numa para abrir a árvore aí.

Para trazer linhas para um repertório a partir de qualquer tabuleiro de análise, escolha {{label:Repertoire.AddLines.Action}} no menu {{label:Board.Action.More}} do tabuleiro. Escolha o repertório e, num repertório com capítulos, o capítulo. Os lances, comentários e marcas do tabuleiro são fundidos; uma resposta sua diferente da do repertório é adicionada ao lado, nunca no seu lugar, e o treino aceita as duas. Nada é escrito enquanto um separador aberto dessa partida do repertório tiver alterações por guardar ou um conflito, quando a posição inicial do tabuleiro não ocorrer no repertório ou quando não houver nada novo; se o repertório mudar enquanto as linhas estão a ser adicionadas, nada é escrito e pode tentar novamente. Um separador aberto do repertório sem alterações por guardar mostra as novas linhas por si só.

Posições com nome e uma parte da árvore:
- Clique com o botão direito num lance da notação e escolha {{label:Notation.Name.NamePosition}} para dar nome à posição que atinge, por exemplo «Najdorf». {{label:Notation.Name.Rename}} e {{label:Notation.Name.Remove}} mudam ou removem um nome.
- O separador {{label:Board.Tabs.Repertoire}} lista as {{label:Board.Practice.Build.NamedPositions}} pela ordem da árvore com as suas linhas e cartões pendentes, e a tabela mostra uma coluna {{label:Board.Practice.Build.Lines}}. Clica numa posição com nome para ires lá e mostrares só essa parte; {{label:Board.Practice.Build.TrainPart}} no seu menu abre {{label:Board.Tabs.Practice}} e pratica só essa parte.
- Uma posição com nome sem outra posição com nome acima nos seus próprios lances aparece abaixo da parte com nome cuja linha transpõe para ela, por isso um nome que acrescentas depois de seguir uma transposição fica com a abertura de onde vieste.
- Clique com o botão direito num lance e escolha {{label:Notation.Focus.ShowLinesFromHere}} para mostrar apenas a parte abaixo dele: os lances que conduzem até aí aparecem numa só linha simples com os seus comentários, seguidos de tudo o que está abaixo. {{label:Notation.Focus.ShowWhole}} no cabeçalho da notação volta a mostrar toda a árvore.
- Quando há mais de 400 lances visíveis, uma posição com nome abre recolhida numa única linha com o nome e o número de linhas; clique na linha para a expandir.
- {{label:Notation.CollapseAll}} no cabeçalho da notação volta a recolher todas as posições com nome e leva a lista ao início, para veres a lista curta das tuas aberturas. O tabuleiro fica onde está até ires para outro lance; as variantes secundárias ficam como estão.
- Acima dos lances, numa linha, estão os nomes das tuas posições com nome no caminho até ao lance atual, a mais exterior primeiro, por exemplo «Caro-Kann › Avanço», seguidos do nome de livro da abertura. Clica num nome para voltar a essa posição; o seu título abre-se. Sem nenhuma posição com nome no caminho, a linha mostra só o nome de livro.
- A árvore de aberturas da posição atual é a tabela do separador {{label:Board.Tabs.Repertoire}}. Um lance com o sinal de transposição está guardado onde a posição é alcançada por outra ordem de lances; um clique leva lá. Para manteres a tabela ao lado da notação, tira o separador da barra como área própria.
- Enquanto uma parte é mostrada, {{label:Board.Tabs.Practice}} conta e pratica só os cartões dessa parte.

Limites de uma árvore grande:
- A sincronização da Biblioteca envia um repertório combinado como qualquer outro ficheiro. O site aceita no máximo 20 000 lances por partida, 40 variantes encadeadas e 5 MB por ficheiro, e não mostra nomes de posições nem recolha.
- O Coach lê no máximo cerca de 8 KB do repertório abaixo da posição sobre a qual pergunta. Perto do início de uma árvore grande isso é apenas uma parte, e o Coach é avisado disso.
- Uma árvore aberta também é guardada no armazenamento de sessão da aplicação. Uma árvore perto de 100 000 lances pode exceder esse armazenamento; a aplicação avisa nesse caso e o ficheiro em si permanece guardado.
