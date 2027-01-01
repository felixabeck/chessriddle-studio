---
id: ai-connections
title: Coach e ligações de IA
summary: Ligue um fornecedor de IA ou um modelo local para ativar o Coach.
source: 20317703c58b4ebd
---

As ligações de IA alimentam o Coach, em todas as páginas e no tabuleiro. Pergunte-lhe sobre o seu xadrez ou sobre como funciona o Studio. Faça a gestão das suas ligações em [[settings-category:coach]] ({{label:Settings.AI}}).

Uma ligação também pode ler a posição de uma lição a partir de uma imagem em [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}): só a imagem é enviada, depois de um aviso que pergunta uma vez por ligação.

Para adicionar uma ligação, escolha uma destas opções em [[settings-category:coach]]:
- {{label:Settings.Coach.SignIn.ChatGpt}}: inicie sessão com a sua conta ChatGPT no navegador. Requer um plano ChatGPT Plus ou Pro: o ChatGPT não permite que outras aplicações usem uma conta gratuita.
- {{label:Settings.Coach.SignIn.Grok}}: inicie sessão no Grok através de um código de dispositivo (não oficial).
- {{label:Settings.Coach.Connections.Add}}: introduza um endereço base compatível com OpenAI e uma chave de API opcional. Estão disponíveis predefinições para OpenAI, Google Gemini, DeepSeek, Qwen, OpenRouter, Ollama e LM Studio. O Coach envia mais de 20 000 tokens com cada pergunta, antes das suas próprias palavras. Por isso, um modelo local no Ollama ou no LM Studio precisa de um comprimento de contexto de pelo menos 64 000 tokens, definido nesse programa. Com menos, as perguntas falham ou o modelo nunca vê uma parte delas.

As chaves e credenciais de início de sessão são guardadas no porta-chaves do sistema do seu computador. Assim que houver pelo menos uma ligação guardada, o Coach aparece no menu {{label:Menu.Help}} ({{label:Navigation.AskCoach}}) e na barra de navegação ({{label:Navigation.AskCoach}}).

Escolha a ligação, o modelo e o nível de raciocínio em [[setting:coach-model]] ({{label:Settings.Coach.Model}}). O Coach responde com essa escolha. O botão do modelo junto a {{label:Coach.Send}} mostra que modelo responde e altera a mesma escolha; {{label:Coach.NewConversation}} fica ao lado.

Utilize {{label:Settings.Coach.Connection.Check}} numa ligação para a verificar e listar os modelos disponíveis, ou {{label:Settings.Coach.Connection.Remove}} para a remover.

Para usar o Coach no tabuleiro de análise:
- Abra o separador {{label:Board.Tabs.Coach}} (ou prima o atalho {{label:Settings.Keybinds.Actions.COACH_TAB}}).
- O Coach precisa de um motor de xadrez local para verificar as respetivas linhas de análise. Escolha o motor utilizado em [[setting:coach-engine]] ({{label:Settings.Coach.Engine}}), ou instale um motor em [[page:engines]] ({{label:SideBar.Engines}}).
- Pergunte sobre a posição no tabuleiro, a partida inteira ou o seu treino. O Coach só verifica a posição com o motor quando a sua pergunta o exige.
- Passe o cursor ou clique nas sequências de lances nas respostas do Coach para as pré-visualizar num minitabuleiro sem alterar a partida. Clique em {{label:Coach.InsertLine}} junto a uma linha para a inserir como variante.

O que o Coach sabe e faz:
- O Coach conhece o seu plano de treino e os seus materiais, o seu caderno, o registo e as revisões de treino e as suas partidas analisadas, e conversa consigo sobre o seu treino, partidas e progresso. Para o seu rating usa a partida com rating mais recente de cada site e ritmo entre as partidas analisadas que lê, cada uma com a data dessa partida, para que um rating antigo apareça como antigo. De cada material de treino conhece o título, o tipo, a área, a nota, a fonte, a série, o estado e o tempo que registou com ele, nunca a sua localização, e não consegue abrir o próprio material. Quando anexas um ficheiro a um material, o Coach pode procurar nele e ler as partes de que uma pergunta precisa.
- Aceite o aviso do Coach uma vez por ligação de IA: a primeira pergunta que envia com uma ligação abre o aviso e clicar em {{label:PersonalCoach.Notice.Accept}} envia a pergunta (nada é enviado antes). O aviso indica o que é enviado ao fornecedor dessa ligação; a mesma lista está no fim desta página. Também pode abrir o aviso antecipadamente com {{label:PersonalCoach.ShowNotice}} no cartão de introdução em [[page:personal-coach]] ({{label:PersonalCoach.Intro.Title}}), ou quando uma caixa de importação ou uma ação iniciada o oferece para uma ligação que ainda não o aceitou. Para parar o Coach numa ligação, remova a ligação em [[settings-category:coach]] ({{label:Settings.AI}}). Quando um novo texto do aviso muda o que é enviado, o Coach pergunta mais uma vez antes da próxima pergunta; o cartão de introdução e o painel do Coach indicam-no.
- Clique em {{label:Navigation.AskCoach}} no cabeçalho para abrir o painel lateral com o Coach junto a qualquer página sem tabuleiro de análise, ou abra [[page:coach]] ({{label:SideBar.Coach}}). Num tabuleiro de análise, {{label:Navigation.AskCoach}} abre o painel {{label:Board.Tabs.Coach}} do tabuleiro. Aí é o mesmo Coach com a mesma conversa: também vê a partida, confirma linhas com o motor e podes inserir as suas linhas como variantes. Para verificar linhas precisa de um motor. Quando o Coach nomeia um lance da partida, um clique leva o tabuleiro a esse lance. Com {{label:Board.SecondWindow.Move}} no topo do painel lateral, o Coach passa para uma segunda janela e fica lá enquanto muda de tabuleiros e páginas. Podes selecionar e copiar perguntas e respostas. A conversa pertence à janela, não à partida. O Studio guarda-a neste computador, por isso volta a estar aberta depois de reiniciar. {{label:Coach.Conversations}}, ao lado de {{label:Coach.NewConversation}}, lista as conversas anteriores por dia para abrir, mudar o nome ou eliminar, com uma pesquisa quando a lista é longa; uma conversa anterior que abra lê a partida aberta nesse momento.
- Na primeira vez que abre o painel lateral, enquanto o Coach ainda não tem notas sobre si, um cartão propõe que o Coach o conheça: {{label:PersonalCoach.Setup.Start}} inicia algumas perguntas curtas sobre o seu objetivo, o seu tempo e a forma como treina, qualquer uma das quais pode saltar, e depois o Coach pode sugerir um plano de treino. {{label:PersonalCoach.Setup.NotNow}} põe o cartão de lado e {{label:PersonalCoach.Setup.Button}} inicia as perguntas mais tarde.
- Em [[page:coach]] → {{label:Coach.Section.MyGames}}, {{label:Coach.Insights.AskCoach}} pergunta ao Coach o que se repete nas partidas que a secção mostra, com o seu período e os seus filtros; o Coach lê então uma linha por partida, até 100. No balanço semanal mais recente e no balanço mensal mais recente em [[page:coach-training]], {{label:Coach.Training.Review.Discuss}} percorre esse balanço. Ambos aparecem enquanto existir uma ligação de IA.
- Pergunte ao Coach por partidas que jogou, como as suas últimas partidas, uma partida contra alguém ou uma partida numa abertura ou de uma certa época: ele procura-as entre as suas partidas analisadas e lê aquelas de que a pergunta precisa, com os seus comentários, a revisão e a sua nota da partida. Enquanto trabalha, mostra quando percorre as suas partidas e que partida lê. Só podem ser encontradas partidas analisadas: as que são suficientemente longas, não demasiado longas e dentro do período de revisão. Quando o Coach nomeia uma das suas partidas numa resposta, um botão ao lado abre a partida com a sua revisão.
- Quando uma das suas partidas ainda não tem análise, o Coach pode dizer-lhe porquê, e pode pedir-lhe que a mande analisar: até 20 partidas de cada vez, também partidas com mais de 12 meses e com a análise automática desligada. O seu motor analisa-as em segundo plano neste computador, antes de qualquer outra partida. Pergunte de novo ao Coach mais tarde para percorrer o resultado. Só as partidas que jogou podem ser analisadas assim.
- O Coach guarda a memória que tem de si em [[page:coach]] → {{label:Coach.Section.Profile}} ({{label:Coach.Profile.Title}}): o seu perfil e {{label:Coach.Profile.CoachNotesTitle}}, que mantém atualizados por iniciativa própria e lê em cada pergunta. O seu percurso no xadrez também está lá; o Coach lê-o quando uma pergunta precisa. Quando lhe pede, ou depois de falarem sobre isso, o Coach também altera as suas próprias entradas do caderno, marcadas com «{{label:Coach.Notebook.Badge.ChangedByCoach}}», e cria materiais de treino a partir do texto que lhe envia. Clique em {{label:Coach.Notebook.Changes.Action.Undo}} por baixo de uma resposta ou de {{label:Coach.Profile.CoachNotesTitle}} para desfazer uma alteração. Também escreve notas de partidas sozinho enquanto {{label:Coach.WriteAccess.GameNotes}} estiver ativado em {{label:Coach.WriteAccess.Title}}, em [[page:coach]] → {{label:Coach.Section.MyGames}}: acrescenta a uma nota que escreveu e só substitui o seu próprio texto se concordar. Quando uma resposta fez várias alterações, {{label:Coach.Notebook.Changes.Action.UndoAll}} anula-as em conjunto.
- O que pode fazer à mão, o Coach faz quando lho pede, e o seu pedido basta: princípios em foco, entradas arquivadas, tipos de erro, apagar entradas do caderno, abrir uma partida, uma página ou um treinador, iniciar uma sessão de prática e alterar as definições do Studio que a lista no fim desta página indica. Três interruptores em {{label:Coach.WriteAccess.Title}} limitam o que mais ele escreve; no início estão todos ligados. Enquanto {{label:Coach.WriteAccess.GameComments}} estiver ligado, o Coach escreve, quando lho pede, comentários, variantes e símbolos de lance nas suas partidas e repertórios guardados, altera os dados das suas partidas e acrescenta partidas, variantes, capítulos e ficheiros de repertório. Só apaga notas de partidas enquanto {{label:Coach.WriteAccess.GameNotes}} estiver ligado, e só altera ou apaga materiais de treino enquanto {{label:Coach.WriteAccess.Training}} estiver ligado. Pode anular as alterações dele, exceto um ficheiro de repertório novo, as definições e que partidas contam como suas, que repõe você mesmo. Nunca apaga ficheiros nem bases de dados, não altera os lances jogados, não gasta dinheiro e não altera as suas próprias ligações e interruptores. Além do que vai para o fornecedor da sua ligação de IA, só envia dados para fora do Studio num caso: quando lhe pede que verifique o seu repertório, o Studio envia posições dele ao ChessDB, e nada é enviado antes de aceitar um aviso. Lê as suas sessões de prática da Prática do repertório, do ChessRiddle Training, dos problemas offline, do treinador de finais e do treinador de coordenadas. Quando lhe diz que as partidas com outro nome ou noutra base de dados são suas, ele acrescenta o nome ou ativa a fonte em {{label:Coach.YourGames.Title}} em [[page:coach]]; é aí que o altera de volta. Pergunte-lhe o que os seus livros de aberturas do ChessBase indicam numa posição: ele lê os livros que adicionou ao explorador de aberturas ({{label:Board.Database.OpeningBooks}}) e nenhum outro.
- Enquanto o acesso de escrita para {{label:Coach.WriteAccess.Training}} estiver ativo em {{label:Coach.WriteAccess.Title}}, como está no início, o Coach guarda ele próprio os planos de treino. Quando está inativo, apenas os propõe, para abrir com {{label:PersonalCoach.Proposal.Review}} em [[page:coach-training]] ({{label:Coach.Section.Training}}) e guardar por iniciativa própria.
- Clique no altifalante ({{label:CoachVoice.Read}}) por baixo de uma resposta para a ouvir. Da primeira vez, o Studio propõe transferir o programa de voz e uma voz para a língua da resposta; nem todas as línguas têm já uma voz. [[setting:coach-read-aloud]] ({{label:Settings.Coach.ReadAloud}}) define quando as respostas são lidas por si, e [[setting:coach-voice-speed]] ({{label:Settings.Coach.VoiceSpeed}}) a que velocidade. A voz funciona neste computador.
- Clique no microfone ({{label:CoachVoice.Input.Start}}) ao lado do campo da pergunta para dizer a sua pergunta, e clique de novo ou prima Enter para terminar. Uma gravação dura no máximo 2 minutos. O Studio escreve neste computador o que disse e coloca-o no campo, onde o pode alterar; só é enviado quando o enviar. A gravação não é guardada.

**{{label:PersonalCoach.Notice.Title}}**

{{label:PersonalCoach.Notice.EveryQuestion.Title}}:
- {{label:PersonalCoach.Notice.EveryQuestion.Conversation}}
- {{label:PersonalCoach.Notice.EveryQuestion.Pictures}}
- {{label:PersonalCoach.Notice.EveryQuestion.Profile}}
- {{label:PersonalCoach.Notice.EveryQuestion.Notes}}
- {{label:PersonalCoach.Notice.EveryQuestion.Log}}
- {{label:PersonalCoach.Notice.EveryQuestion.Calendar}}
- {{label:PersonalCoach.Notice.EveryQuestion.Materials}}
- {{label:PersonalCoach.Notice.EveryQuestion.Games}}
- {{label:PersonalCoach.Notice.EveryQuestion.Overview}}
- {{label:PersonalCoach.Notice.EveryQuestion.Page}}

{{label:PersonalCoach.Notice.LookUp.Title}}:
- {{label:PersonalCoach.Notice.LookUp.Notebook}}
- {{label:PersonalCoach.Notice.LookUp.Background}}
- {{label:PersonalCoach.Notice.LookUp.Games}}
- {{label:PersonalCoach.Notice.LookUp.Repertoire}}
- {{label:PersonalCoach.Notice.LookUp.RepertoireCheck}}
- {{label:PersonalCoach.Notice.LookUp.PracticeSessions}}
- {{label:PersonalCoach.Notice.LookUp.AccountPuzzles}}
- {{label:PersonalCoach.Notice.LookUp.TrainingOptions}}
- {{label:PersonalCoach.Notice.LookUp.Settings}}
- {{label:PersonalCoach.Notice.LookUp.StudioHelp}}
- {{label:PersonalCoach.Notice.LookUp.OwnGames}}
- {{label:PersonalCoach.Notice.LookUp.Databases}}
- {{label:PersonalCoach.Notice.LookUp.OpeningBooks}}
- {{label:PersonalCoach.Notice.LookUp.File}}
- {{label:PersonalCoach.Notice.LookUp.Engine}}

{{label:PersonalCoach.Notice.Board.Title}}:
- {{label:PersonalCoach.Notice.Board.Position}}
- {{label:PersonalCoach.Notice.Board.Repertoire}}
- {{label:PersonalCoach.Notice.Board.Review}}
- {{label:PersonalCoach.Notice.Board.Engine}}

{{label:PersonalCoach.Notice.OnStart.Title}}:
- {{label:PersonalCoach.Notice.OnStart.Job}}
- {{label:PersonalCoach.Notice.OnStart.ImportNotes}}
- {{label:PersonalCoach.Notice.OnStart.GameNotes}}
- {{label:PersonalCoach.Notice.OnStart.TrackingSheet}}
- {{label:PersonalCoach.Notice.OnStart.Picture}}
- {{label:PersonalCoach.Notice.OnStart.PracticeFeedback}}
