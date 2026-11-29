---
id: coach-training
title: Coach: o seu treino
summary: Mantenha o seu próprio plano de treino, materiais de estudo, notas de sessão em minutos e revisões semanais ou mensais no Studio — tudo local e segundo as suas regras.
source: 8ce16ab7834685f4
---

Abra [[page:coach]] ({{label:SideBar.Coach}}) e mude para [[page:coach-training]] ({{label:Coach.Section.Training}}) para manter o plano de treino, materiais, notas de sessão e revisões num só lugar. Tudo aqui funciona sem ligação de IA, nada é obrigatório e nada sai deste computador.

Enquanto não existir um plano, {{label:Coach.Section.Training}} começa com uma pergunta e três escolhas:
- {{label:Coach.Training.Setup.Suggest}}: indique quantas horas por semana (1 a 40) quer treinar, e o Studio prepara um plano inicial dividido em 3:3:2:2 por quatro áreas (jogar e analisar partidas próprias, tática e cálculo, aberturas, e finais e estratégia), com três perguntas semanais e três mensais. Tudo na sugestão pode ser editado antes de guardar.
- {{label:Coach.Training.Setup.HavePlan}}: abre um editor em branco para introduzir a sua própria estrutura de raiz.
- {{label:Coach.Training.Setup.NotNow}}: salta a configuração por agora e lembra a sua escolha; pode voltar à mesma pergunta quando quiser com {{label:Coach.Training.Plan.StartPlan}} em {{label:Coach.Training.Tab.Plan}}.

A secção tem quatro vistas, além de {{label:Coach.Training.Action.LogSession}} no cabeçalho:
- {{label:Coach.Training.Tab.Week}}: mostra a semana atual (a partir do dia definido no plano, segunda-feira por predefinição), setas para recuar ou avançar semanas, barras dos minutos registados junto ao objetivo semanal opcional de cada área, minutos sem área, total e número de sessões, e as notas da semana da mais recente para a mais antiga. Aqui não são mostrados ratings, resultados nem séries.
- {{label:Coach.Training.Tab.Plan}}: mostra o seu objetivo, uma nota livre (onde escreve as suas próprias regras, como dias de descanso — o Studio não tem calendário por dias da semana), o primeiro dia da semana, áreas de treino com objetivos semanais opcionais e perguntas de revisão semanais e mensais. Clique em {{label:Coach.Notebook.Action.Edit}} para alterar qualquer dado; renomear uma área mantém as sessões associadas e removê-la deixa essas sessões sem área.
- {{label:Coach.Training.Tab.Materials}}: lista livros, cursos, coleções de exercícios ou outros recursos com tipo, área, localização e nota opcionais. Os endereços web abrem no navegador ao clicar; referências de estante ou outras localizações ficam em texto simples. Use {{label:Coach.Training.Materials.Finish}} para marcar um recurso como concluído, ative {{label:Coach.Training.Materials.ShowFinished}} para ver concluídos e clique em {{label:Coach.Training.Materials.Reopen}} para reabrir um.
- {{label:Coach.Training.Tab.Reviews}}: mostra revisões sugeridas e as suas revisões semanais e mensais guardadas, da mais recente para a mais antiga.

Clique em {{label:Coach.Training.Action.LogSession}} a partir de qualquer vista em {{label:Coach.Section.Training}} para registar manualmente uma sessão em minutos — quer tenha ocorrido no Studio, num livro ou no tabuleiro. Escolha a data (hoje por predefinição), os minutos, uma área opcional, um material não concluído opcional e uma nota; pode editar e eliminar notas mais tarde.

As revisões semanais e mensais são propostas, nunca impostas:
- Ao abrir [[page:coach]], o Studio verifica se a última semana terminada ou o último mês civil terminado ainda não foi revisto nem ignorado e se existe um plano ou alguma sessão registada nesse período. Apenas o último período terminado é proposto, nunca atrasos acumulados, e nada aparece fora de [[page:coach]].
- Escolha {{label:Coach.Training.Review.Skip}} para dispensar uma proposta sem escrever revisão, ou inicie a revisão para ver três blocos de factos ao lado das suas perguntas: {{label:Coach.Training.Review.Facts.Training}} (minutos registados face aos objetivos), {{label:Coach.Training.Review.Facts.OwnGames}} (contagem de partidas revistas e erros por tipo na cache local) e {{label:Coach.Training.Review.Facts.GameNotes}} (número de notas, conclusões por categoria e princípios cumpridos ou quebrados).
- As revisões mensais incluem também {{label:Coach.Training.Review.RatingsTitle}}, onde escreve manualmente as linhas de rating que quiser (como rápidas ou presencial), com os rótulos e até seis valores anteriores mostrados ao lado. Deixe o valor em branco para omitir essa linha ao guardar.
- As revisões mantêm os factos guardados tal como foram mostrados; editar uma revisão mais tarde atualiza respostas e ratings sem reescrever os factos guardados, e {{label:Common.Delete}} pede confirmação uma vez antes de apagar.

O Treino partilha a mesma base de dados local que [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}). Abra {{label:Coach.Notebook.Menu.Label}} no caderno para executar {{label:Coach.Notebook.Menu.Export}} — que também inclui plano, materiais, notas de sessão por mês e revisões — e usar as mesmas cópias de segurança diárias e opções de recuperação.
