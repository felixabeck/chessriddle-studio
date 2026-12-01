---
id: coach-notebook
title: Treinador: o seu caderno
summary: Guarde os seus princípios de xadrez, lições ligadas a uma posição, notas de estudo e notas de partida com contagem de erros no Studio, com cópias de segurança diárias e exportação em Markdown.
source: 76ad3d5c9d698c99
---

Abra [[page:coach]] ({{label:SideBar.Coach}}) e mude para [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}) para reunir num só lugar os seus princípios de xadrez, lições com posição, notas de estudo e notas de partida. O caderno começa vazio, permanece neste computador e funciona sem ligação de IA.

O caderno tem quatro separadores com contadores:
- {{label:Coach.Notebook.Tab.Principles}}: regras e hábitos pelos quais quer jogar. Coloque até cinco princípios em foco com o botão do alvo: um princípio em foco mostra no seu cartão um alvo preenchido e {{label:Coach.Notebook.Badge.InFocus}}, e o cartão fica onde está. Ao carregar a lista, os princípios em foco aparecem primeiro. O Studio recomenda cerca de três; arquivar um princípio retira-o do foco. Um princípio mostra «mantido em N de M partidas avaliadas» nas dez notas de partida mais recentes que o avaliam.
- {{label:Coach.Notebook.Tab.Lessons}}: posições-chave com uma sequência de lances opcional e notas. Clique em {{label:Coach.Notebook.Action.OpenInAnalysis}} num cartão de lição para abrir essa posição e a respetiva linha num novo separador de análise.
- {{label:Coach.Notebook.Tab.Notes}}: notas livres de estudo, reflexões e lembretes.
- {{label:Coach.Notebook.Tab.GameNotes}}: conclusões, lições por lance, avaliações de princípios e contagem de erros das suas partidas.

Clique em {{label:Coach.Notebook.Action.New}} para criar um princípio, lição ou nota, ou em {{label:Coach.Notebook.Action.Edit}} num cartão para a alterar:
- Adicione um rótulo de grupo opcional para organizar os cartões sob títulos de grupo, com as entradas sem grupo primeiro. Os grupos existentes surgem como sugestões.
- Escreva notas em texto simples com marcação ligeira: parágrafos, listas `-` e `1.`, `**negrito**`, `*itálico*` e código em linha entre acentos graves.
- Use a caixa de pesquisa para filtrar por título, notas, grupo ou fonte.
- Use {{label:Coach.Notebook.Action.Archive}} para ocultar entradas inativas, ative {{label:Coach.Notebook.ShowArchived}} para as voltar a ver e clique em {{label:Coach.Notebook.Action.Restore}} para as recuperar. {{label:Coach.Notebook.Action.Delete}} pede confirmação uma vez e apaga de forma permanente.

Para guardar uma posição diretamente a partir de um tabuleiro de análise, abra {{label:Board.Action.More}} na barra superior e escolha {{label:Board.Action.SavePositionToNotebook}}. O Studio pré-preenche a posição selecionada, a orientação do tabuleiro, até dez lances seguintes e uma fonte dos cabeçalhos da partida sem a alterar.

Com uma ligação de IA, uma lição pode tirar a sua posição de uma imagem, como uma captura de ecrã de um livro ou de um curso online:
- No diálogo da lição, clique em {{label:Coach.Notebook.Picture.Paste}} (ou prima Ctrl/Cmd+V fora de um campo de texto) ou em {{label:Coach.Notebook.Picture.Choose}} para escolher um ficheiro JPEG, PNG ou WebP. A imagem aparece no diálogo e, assim que uma posição é lida, o tabuleiro pequeno aparece ao lado.
- Clique no botão com o nome da sua ligação para ler a posição. Antes de a primeira imagem ir para uma ligação, o Studio pergunta uma vez ({{label:Coach.Notebook.Picture.Notice.Title}}).
- A posição aparece em {{label:Coach.Notebook.Dialog.PositionLabel}}, e {{label:Common.Undo}} repõe o que o campo tinha antes. Corrija nesse campo uma peça mal lida; {{label:Coach.Notebook.Dialog.SideToMove}}, que todas as lições têm, define de quem é a vez de jogar.
- O Studio nunca guarda a imagem: desaparece quando a remove, escolhe outro tipo ou fecha o diálogo.

Com uma ligação de IA, pode trazer para o caderno as notas que guarda noutro sítio, como um documento de treino:
- Abra o menu {{label:Coach.Notebook.Menu.Label}} e escolha {{label:Coach.Notebook.Menu.Import}}. Escolha um documento Word (.docx), um ficheiro de texto (.txt) ou um ficheiro Markdown (.md), ou cole texto. Os ficheiros PDF não podem ser importados. Uma imagem num documento Word passa a ser `[picture 1]`, `[picture 2]` e assim por diante no texto e não é enviada com ele; durante a importação, o Studio guarda até 200 imagens de um documento como pequenas cópias.
- A caixa de diálogo mostra o tamanho do texto e em quantas partes é lido. Nada é enviado antes de clicar no botão que nomeia a sua ligação; depois, o texto vai para esse fornecedor parte a parte. O Coach pessoal tem de estar ativado para essa ligação.
- O modelo organiza as suas notas em princípios, lições e notas com as suas próprias palavras, e propõe um plano de treino quando as notas descrevem como treina. Não acrescenta conselhos seus. Uma proposta que fala de um tabuleiro numa imagem mostra essa imagem; clique nela para a ver maior.
- Depois, o Studio marca as propostas que já estão no seu caderno e as cópias posteriores de uma proposta que aparece duas vezes no texto; estas começam desligadas, e a primeira cópia fica ligada, a menos que já esteja no seu caderno. O modelo marca também as propostas que dizem o mesmo ou se contradizem, com o seu motivo. Clique em {{label:Coach.Import.SkipCompare}} para abrir a revisão sem as marcas do modelo.
- Na revisão, ligue ou desligue cada proposta e clique em {{label:Coach.Import.Review.Edit}} para mudar o título, as notas, o grupo ou o tipo. Reveja um plano proposto com {{label:PersonalCoach.Proposal.Review}} e veja em {{label:Coach.Import.Review.NotImported}} o que ficou de fora.
- Para dar a essa proposta a sua posição, clique no botão dela que indica a sua ligação, ou leia as posições de todas as imagens de uma vez com o botão acima das propostas. Só então uma imagem é enviada a esse fornecedor, uma de cada vez; {{label:Common.Stop}} termina a leitura. A posição lida aparece num pequeno tabuleiro ao lado da imagem. Corrija-a em {{label:Coach.Notebook.Dialog.PositionLabel}}, com {{label:Coach.Notebook.Dialog.SideToMove}} ou {{label:Coach.Notebook.Dialog.FlipBoard}}, e clique em {{label:Coach.Import.Picture.Use}}: a proposta passa a ser uma lição que abre nessa posição. {{label:Coach.Import.Picture.NoPosition}} deixa a proposta como estava, e {{label:Coach.Import.Picture.UseAll}} usa cada posição lida tal como está. O Studio nunca guarda uma imagem: a lição guarda apenas a posição.
- {{label:Coach.Import.Save.Button}} guarda de uma vez todas as propostas ligadas como entradas suas, com uma fonte que nomeia a importação, o ficheiro (ou o texto colado) e a data. Antes disso nada é guardado, e fechar a revisão pede uma confirmação.

Escreva uma nota de partida a partir de um tabuleiro de análise sem alterar a partida:
- Abra {{label:Board.Action.More}} e escolha {{label:Board.Action.GameNote}} para escrever ou editar a nota da partida aberta.
- Clique em {{label:Board.Analysis.Report.Note}} num momento-chave do painel {{label:Board.Analysis.Report}} para adicionar uma lição pré-preenchida para esse lance.
- Clique com o botão direito num lance da linha principal e escolha {{label:Coach.Notebook.GameNote.AddTakeaway}} para adicionar uma lição a esse lance. Os lances de variantes secundárias não têm esta opção.
- Escreva uma {{label:Coach.Notebook.GameNote.ConclusionLabel}}, adicione {{label:Coach.Notebook.GameNote.TakeawaysLabel}} para lances da linha principal ou para toda a partida com um tipo de erro, e marque manualmente os seus princípios em foco como {{label:Coach.Notebook.GameNote.Kept}}, {{label:Coach.Notebook.GameNote.Broken}} ou {{label:Coach.Notebook.GameNote.NotRated}}.
- O Studio começa com quatro tipos de erro predefinidos no idioma da interface: {{label:Coach.Notebook.GameNote.DefaultCategory.OwnCandidateMissed}}, {{label:Coach.Notebook.GameNote.DefaultCategory.OpponentCandidateMissed}}, {{label:Coach.Notebook.GameNote.DefaultCategory.CalculationError}} e {{label:Coach.Notebook.GameNote.DefaultCategory.EvaluationError}}. Escolha {{label:Coach.Notebook.GameNote.ManageCategories}} na janela da nota ou junto à contagem para adicionar, renomear, reordenar ou remover categorias; renomear mantém todas as contagens, enquanto remover mantém o texto da lição e limpa a categoria.
- Uma nota de partida pertence aos lances da partida, não a um ficheiro ou registo de base de dados. Duas partidas com os mesmos lances partilham a mesma nota. Se alterar os lances da partida mais tarde, a partida alterada começa sem nota e a nota antiga permanece em {{label:Coach.Notebook.Tab.GameNotes}}.

Com uma ligação de IA, as partidas que comentou pessoalmente podem tornar-se notas de partida sem as escrever de novo:
- No separador {{label:Coach.Notebook.Tab.GameNotes}}, clique em {{label:Coach.GameImport.Entry}} e escolha uma fonte das suas partidas em {{label:Coach.Section.MyGames}}. O Coach pessoal tem de estar ligado para a ligação.
- O Studio percorre as 2000 partidas mais recentes dessa fonte neste computador. Só lê uma partida quando é sua e contém pelo menos 40 caracteres dos seus próprios comentários. Uma partida que já tem nota de partida fica de fora; de duas partidas com os mesmos lances, só a mais recente é lida. Quando a partida inteira é demasiado longa para enviar, segue a sua linha principal com todos os comentários dela, mas sem as variantes; uma partida cuja linha principal é demasiado longa com os comentários fica de fora, em vez de ser enviada sem eles. A caixa de diálogo mostra quantas partidas foram percorridas e porque ficaram partidas de fora.
- Nada é enviado antes de clicar no botão que indica a sua ligação. Depois, cada partida vai para esse fornecedor com os seus lances, cabeçalhos e os seus comentários, uma partida de cada vez, no máximo 200 partidas por ronda. Clique em {{label:Coach.GameImport.Stop}} para parar; as partidas lidas até aí ficam na revisão.
- O modelo usa apenas o que escreveu nos seus comentários. Escreve uma conclusão e lições pelas suas próprias palavras e não acrescenta avaliação nem conselho próprios. Uma lição só recebe um dos seus tipos de erro quando o seu comentário o deixa claro. As partidas antigas não recebem avaliações de princípios.
- Em {{label:Coach.GameImport.Review.Title}}, ligue ou desligue cada nota proposta e edite a sua conclusão e lições. As listas abaixo mostram que partidas não tinham nada a anotar e quais não puderam ser lidas.
- O botão de guardar guarda de uma vez todas as notas ligadas. Antes disso nada é guardado, uma nota de partida existente nunca é substituída e fechar a revisão pergunta uma vez. A ronda seguinte continua com as partidas que ainda não têm nota de partida.

Use o separador {{label:Coach.Notebook.Tab.GameNotes}} para rever notas e identificar padrões:
- Pesquise por nomes dos jogadores, conclusão e texto das lições, edite ou apague notas, ou mostre a posição de uma lição num pequeno tabuleiro.
- Clique em {{label:Common.OpenGame}} para abrir uma cópia dos lances guardados num novo separador de análise (não a sua própria partida anotada). Clique em {{label:Coach.Notebook.Action.OpenInAnalysis}} numa lição para abrir essa cópia no respetivo lance.
- {{label:Coach.Notebook.Tally.Title}} conta lições por categoria em {{label:Coach.Notebook.Tally.WindowLast10}}, {{label:Coach.Notebook.Tally.WindowLast30}} ou {{label:Coach.Notebook.Tally.WindowAll}} notas de partida e desenha barras junto aos números.

Abra o menu {{label:Coach.Notebook.Menu.Label}} para exportar ou verificar as cópias de segurança:
- Escolha {{label:Coach.Notebook.Menu.Export}} para guardar um documento Markdown com todas as entradas ativas, um apêndice das entradas arquivadas e as suas notas de partida.
- O Studio guarda automaticamente uma cópia de segurança diária antes da primeira alteração de cada dia e mantém as sete mais recentes. Antes de atualizar o formato do caderno para as notas de partida, o Studio guarda também uma cópia separada (`notebook-before-v2.db3`) na pasta de cópias de segurança. O menu mostra a data da cópia mais recente.
- Se o ficheiro do caderno ficar danificado, o Studio deixa-o intacto e oferece duas ações de recuperação: restaurar a cópia de segurança válida mais recente ou escolher {{label:Coach.Notebook.Recovery.StartEmpty}}. Ambas as ações mantêm o ficheiro danificado como cópia separada.
