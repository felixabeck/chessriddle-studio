---
id: coach-notebook
title: Treinador: o seu caderno
summary: Guarde os seus princípios de xadrez, lições ligadas a uma posição e notas de estudo no Studio, com cópias de segurança diárias e exportação em Markdown.
source: 6a6c0ad25072eb30
---

Abra [[page:coach]] ({{label:SideBar.Coach}}) e mude para [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}) para reunir num só lugar os seus princípios de xadrez, lições com posição e notas de estudo. O caderno começa vazio, permanece neste computador e funciona sem ligação de IA.

O caderno tem três separadores com contadores:
- {{label:Coach.Notebook.Tab.Principles}}: regras e hábitos pelos quais quer jogar. Coloque até cinco princípios em foco para aparecerem primeiro em {{label:Coach.Notebook.Focus.Heading}}. O Studio recomenda cerca de três; arquivar um princípio retira-o do foco.
- {{label:Coach.Notebook.Tab.Lessons}}: posições-chave com uma sequência de lances opcional e notas. Clique em {{label:Coach.Notebook.Action.OpenInAnalysis}} num cartão de lição para abrir essa posição e a respetiva linha num novo separador de análise.
- {{label:Coach.Notebook.Tab.Notes}}: notas livres de estudo, reflexões e lembretes.

Clique em {{label:Coach.Notebook.Action.New}} para criar uma entrada ou em {{label:Coach.Notebook.Action.Edit}} num cartão para a alterar:
- Adicione um rótulo de grupo opcional para organizar os cartões sob títulos de grupo, com as entradas sem grupo primeiro. Os grupos existentes surgem como sugestões.
- Escreva notas em texto simples com marcação ligeira: parágrafos, listas `-` e `1.`, `**negrito**`, `*itálico*` e código em linha entre acentos graves.
- Use a caixa de pesquisa para filtrar por título, notas, grupo ou fonte.
- Use {{label:Coach.Notebook.Action.Archive}} para ocultar entradas inativas, ative {{label:Coach.Notebook.ShowArchived}} para as voltar a ver e clique em {{label:Coach.Notebook.Action.Restore}} para as recuperar. {{label:Coach.Notebook.Action.Delete}} pede confirmação uma vez e apaga de forma permanente.

Para guardar uma posição diretamente a partir de um tabuleiro de análise, abra {{label:Board.Action.More}} na barra superior e escolha {{label:Board.Action.SavePositionToNotebook}}. O Studio pré-preenche a posição selecionada, a orientação do tabuleiro, até dez lances seguintes e uma fonte dos cabeçalhos da partida sem a alterar.

Abra o menu {{label:Coach.Notebook.Menu.Label}} para exportar ou verificar as cópias de segurança:
- Escolha {{label:Coach.Notebook.Menu.Export}} para guardar um documento Markdown com todas as entradas ativas e um apêndice das entradas arquivadas.
- O Studio guarda automaticamente uma cópia de segurança diária antes da primeira alteração de cada dia e mantém as sete mais recentes. O menu mostra a data da cópia mais recente.
- Se o ficheiro do caderno ficar danificado, o Studio deixa-o intacto e oferece duas ações de recuperação: restaurar a cópia de segurança válida mais recente ou escolher {{label:Coach.Notebook.Recovery.StartEmpty}}. Ambas as ações mantêm o ficheiro danificado como cópia separada.
