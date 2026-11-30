---
id: ai-connections
title: Coach e ligações de IA
summary: Ligue um fornecedor de IA ou um modelo local para ativar o Coach no tabuleiro de análise e o Assistant.
source: ec81695bd0bce5a2
---

As ligações de IA alimentam tanto o Coach (no tabuleiro de análise) como o Assistant. Faça a gestão das suas ligações em [[settings-category:coach]] ({{label:Settings.AI}}).

Uma ligação também pode ler a posição de uma lição a partir de uma imagem em [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}): só a imagem é enviada, depois de um aviso que pergunta uma vez por ligação.

Para adicionar uma ligação, escolha uma destas opções em [[settings-category:coach]]:
- {{label:Settings.Coach.SignIn.ChatGpt}}: inicie sessão com a sua conta ChatGPT no navegador.
- {{label:Settings.Coach.SignIn.Grok}}: inicie sessão no Grok através de um código de dispositivo (não oficial).
- {{label:Settings.Coach.Connections.Add}}: introduza um endereço base compatível com OpenAI e uma chave de API opcional. Estão disponíveis predefinições para OpenAI, Google Gemini, DeepSeek, Qwen, OpenRouter, Ollama e LM Studio.

As chaves e credenciais de início de sessão são guardadas no porta-chaves do sistema do seu computador. Assim que houver pelo menos uma ligação guardada, o Assistant aparece no menu {{label:Menu.Help}} ({{label:Menu.Help.Assistant}}) e na barra de navegação ({{label:Navigation.Assistant}}).

Escolha a ligação, o modelo e o nível de raciocínio em [[setting:coach-model]] ({{label:Settings.Coach.Model}}). O Coach e o Assistant respondem ambos com essa mesma escolha. O botão do modelo junto a {{label:Coach.Send}} em qualquer um dos painéis mostra que modelo responde e altera a mesma escolha; {{label:Coach.NewConversation}} fica ao lado.

Utilize {{label:Settings.Coach.Connection.Check}} numa ligação para a verificar e listar os modelos disponíveis, ou {{label:Settings.Coach.Connection.Remove}} para a remover.

Para usar o Coach no tabuleiro de análise:
- Abra o separador {{label:Board.Tabs.Coach}} (ou prima o atalho {{label:Settings.Keybinds.Actions.COACH_TAB}}).
- O Coach precisa de um motor de xadrez local para verificar as respetivas linhas de análise. Escolha o motor utilizado em [[setting:coach-engine]] ({{label:Settings.Coach.Engine}}), ou instale um motor em [[page:engines]] ({{label:SideBar.Engines}}).
- Faça perguntas sobre a posição atual. Antes da primeira mensagem enviada a uma ligação, o Studio apresenta um aviso com o que é enviado (a posição, o PGN da partida atual, a análise do motor, as estatísticas de lances da base de dados de referência, se estiver selecionada, e as linhas correspondentes do repertório).
- Passe o cursor ou clique nas sequências de lances nas respostas do Coach para as pré-visualizar num minitabuleiro sem alterar a partida. Clique em {{label:Coach.InsertLine}} junto a uma linha para a inserir como variante.

Para usar o seu Coach pessoal:
- O seu Coach pessoal conhece o seu plano de treino e os seus materiais, o seu caderno, o registo e as revisões de treino e as suas partidas analisadas, e conversa consigo sobre o seu treino, partidas e progresso. Para o seu rating usa a partida com rating mais recente de cada site e ritmo entre as partidas analisadas que lê, cada uma com a data dessa partida, para que um rating antigo apareça como antigo. De cada material de treino conhece o título, o tipo, a área, a nota, se o concluiu e o tempo que registou com ele, nunca a sua localização, e não consegue abrir o próprio material.
- Ative-o por ligação de IA com {{label:PersonalCoach.TurnOn}} no cartão de apresentação em [[page:personal-coach]] ({{label:PersonalCoach.Intro.Title}}) ou no modo {{label:PersonalCoach.Title}} do painel lateral. Desative-o por ligação em [[settings-category:coach]] ({{label:Settings.AI}}) → [[setting:coach-personal]] ({{label:Settings.Coach.PersonalCoach}}).
- Antes de ativar, o Studio apresenta um aviso com o que cada pergunta envia para o fornecedor dessa ligação: a sua pergunta e a conversa atual; as notas do Coach; o seu plano de treino; os seus princípios em foco; o registo e as revisões de treino, com o material de cada sessão; os seus materiais de treino com as respetivas notas, se estão concluídos e o tempo registado com cada um; entradas do caderno e notas de partida consultadas pelo Coach; um resumo das partidas analisadas com datas, resultados, nomes dos adversários, o rating de ambos os jogadores e se a partida foi jogada no Lichess, no Chess.com ou noutro local, com o seu rating mais recente por site e ritmo; e o que a página aberta mostra. O Studio informa o Coach do que a página aberta mostra em cada pergunta.
- Depois de ativado, clique em {{label:Navigation.AskCoach}} no cabeçalho para abrir o painel lateral em modo {{label:PersonalCoach.Title}} junto a qualquer página sem tabuleiro de análise (um seletor no topo alterna entre {{label:PersonalCoach.Title}} e {{label:Assistant.Title}}), ou abra [[page:coach]] ({{label:SideBar.Coach}}). Num tabuleiro de análise, {{label:Navigation.AskCoach}} abre o painel {{label:Board.Tabs.Coach}} do tabuleiro, que responde sobre a posição.
- O Coach guarda notas em [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}) no separador {{label:Coach.Notebook.Tab.CoachNotes}}, com a marca «{{label:Coach.Notebook.Badge.WrittenByCoach}}». Clique em {{label:Coach.Notebook.Changes.Action.Undo}} por baixo de uma resposta ou em {{label:Coach.Notebook.Tab.CoachNotes}} para anular uma alteração.
- Apenas propõe planos de treino para abrir com {{label:PersonalCoach.Proposal.Review}} em [[page:coach-training]] ({{label:Coach.Section.Training}}) e guardar por iniciativa própria. A conversa não é guardada após fechar a janela.
