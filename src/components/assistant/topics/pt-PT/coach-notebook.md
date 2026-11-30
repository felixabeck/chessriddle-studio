---
id: coach-notebook
title: Treinador: o seu caderno
summary: Guarde os seus princípios de xadrez, lições ligadas a uma posição, notas de estudo e notas de partida com contagem de erros no Studio, com cópias de segurança diárias e exportação em Markdown.
source: cb73c4e8e23dc32b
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

Escreva uma nota de partida a partir de um tabuleiro de análise sem alterar a partida:
- Abra {{label:Board.Action.More}} e escolha {{label:Board.Action.GameNote}} para escrever ou editar a nota da partida aberta.
- Clique em {{label:Board.Analysis.Report.Note}} num momento-chave do painel {{label:Board.Analysis.Report}} para adicionar uma lição pré-preenchida para esse lance.
- Clique com o botão direito num lance da linha principal e escolha {{label:Coach.Notebook.GameNote.AddTakeaway}} para adicionar uma lição a esse lance. Os lances de variantes secundárias não têm esta opção.
- Escreva uma {{label:Coach.Notebook.GameNote.ConclusionLabel}}, adicione {{label:Coach.Notebook.GameNote.TakeawaysLabel}} para lances da linha principal ou para toda a partida com um tipo de erro, e marque manualmente os seus princípios em foco como {{label:Coach.Notebook.GameNote.Kept}}, {{label:Coach.Notebook.GameNote.Broken}} ou {{label:Coach.Notebook.GameNote.NotRated}}.
- O Studio começa com quatro tipos de erro predefinidos no idioma da interface: {{label:Coach.Notebook.GameNote.DefaultCategory.OwnCandidateMissed}}, {{label:Coach.Notebook.GameNote.DefaultCategory.OpponentCandidateMissed}}, {{label:Coach.Notebook.GameNote.DefaultCategory.CalculationError}} e {{label:Coach.Notebook.GameNote.DefaultCategory.EvaluationError}}. Escolha {{label:Coach.Notebook.GameNote.ManageCategories}} na janela da nota ou junto à contagem para adicionar, renomear, reordenar ou remover categorias; renomear mantém todas as contagens, enquanto remover mantém o texto da lição e limpa a categoria.
- Uma nota de partida pertence aos lances da partida, não a um ficheiro ou registo de base de dados. Duas partidas com os mesmos lances partilham a mesma nota. Se alterar os lances da partida mais tarde, a partida alterada começa sem nota e a nota antiga permanece em {{label:Coach.Notebook.Tab.GameNotes}}.

Use o separador {{label:Coach.Notebook.Tab.GameNotes}} para rever notas e identificar padrões:
- Pesquise por nomes dos jogadores, conclusão e texto das lições, edite ou apague notas, ou mostre a posição de uma lição num pequeno tabuleiro.
- Clique em {{label:Common.OpenGame}} para abrir uma cópia dos lances guardados num novo separador de análise (não a sua própria partida anotada). Clique em {{label:Coach.Notebook.Action.OpenInAnalysis}} numa lição para abrir essa cópia no respetivo lance.
- {{label:Coach.Notebook.Tally.Title}} conta lições por categoria em {{label:Coach.Notebook.Tally.WindowLast10}}, {{label:Coach.Notebook.Tally.WindowLast30}} ou {{label:Coach.Notebook.Tally.WindowAll}} notas de partida e desenha barras junto aos números.

Abra o menu {{label:Coach.Notebook.Menu.Label}} para exportar ou verificar as cópias de segurança:
- Escolha {{label:Coach.Notebook.Menu.Export}} para guardar um documento Markdown com todas as entradas ativas, um apêndice das entradas arquivadas e as suas notas de partida.
- O Studio guarda automaticamente uma cópia de segurança diária antes da primeira alteração de cada dia e mantém as sete mais recentes. Antes de atualizar o formato do caderno para as notas de partida, o Studio guarda também uma cópia separada (`notebook-before-v2.db3`) na pasta de cópias de segurança. O menu mostra a data da cópia mais recente.
- Se o ficheiro do caderno ficar danificado, o Studio deixa-o intacto e oferece duas ações de recuperação: restaurar a cópia de segurança válida mais recente ou escolher {{label:Coach.Notebook.Recovery.StartEmpty}}. Ambas as ações mantêm o ficheiro danificado como cópia separada.
