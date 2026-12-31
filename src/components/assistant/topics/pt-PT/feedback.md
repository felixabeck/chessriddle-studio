---
id: feedback
title: Comentários, registos, limpeza de dados guardados e atualizações
summary: Envie comentários, abra os registos da aplicação, recarregue ou limpe os dados guardados, consulte a versão da aplicação e instale atualizações.
source: d54fc43e08ba6e57
---

Utilize [[feedback]] ({{label:Menu.Help.SendFeedback}}) para comunicar um erro, sugerir uma funcionalidade, enviar um elogio ou partilhar outras observações diretamente com o programador.

Pode abrir o formulário de comentários a qualquer momento através do botão {{label:Navigation.Feedback}} na barra de navegação ou em {{label:Menu.Help}} -> {{label:Menu.Help.SendFeedback}}.

No formulário pode escolher um tipo ({{label:Feedback.Type.Bug}}, {{label:Feedback.Type.Suggestion}}, {{label:Feedback.Type.Praise}} ou {{label:Feedback.Type.Other}}), escrever uma mensagem (10 a 5.000 caracteres), indicar opcionalmente um endereço de e-mail para resposta e anexar opcionalmente uma captura de ecrã ({{label:Feedback.TakeScreenshot}}) ou uma imagem ({{label:Feedback.ChooseImage}}). A versão da aplicação e o sistema operativo são incluídos com a mensagem.

Quando algo no Studio falha ou falta, o Coach pode preparar uma mensagem para o Felix, que desenvolve o Studio. Aparece num cartão por baixo da resposta: envia-a com {{label:PersonalCoach.Feedback.Send}}, altera-a no formulário com {{label:PersonalCoach.Feedback.Edit}} ou recusa-a com {{label:PersonalCoach.Feedback.Decline}}. Podes ler a mensagem completa no cartão e nada é enviado sem o teu clique.

As ferramentas de resolução de problemas encontram-se em [[settings-category:advanced]] ({{label:Settings.Advanced}}):
- **Registos**: abra [[setting:open-logs]] ({{label:Menu.Help.OpenLogs}}) para abrir a pasta que contém os ficheiros de registo da aplicação.
- **Recarregar**: abra [[setting:reload]] ({{label:Menu.View.Reload}}) para recarregar a janela da aplicação.
- **Limpar dados guardados**: abra [[setting:clear-saved-data]] ({{label:Menu.Help.ClearSavedData}}) para eliminar, após confirmação, as definições, as listas de contas e motores, os esquemas do tabuleiro, as preparações contra adversários e os separadores abertos. As partidas com alterações não guardadas perdem-se; a pergunta indica quantas são. Os ficheiros PGN, as bases de dados e o progresso de treino mantêm-se.

**Versão da aplicação e atualizações**:
- Consulte a versão instalada, a versão do Tauri e o sistema operativo em {{label:Menu.Help}} -> {{label:Menu.Help.About}} no menu da aplicação. A versão instalada também aparece no fundo de [[page:settings]].
- O Studio procura atualizações automaticamente após o arranque. Quando houver uma atualização disponível, uma caixa de confirmação pergunta se pretende transferi-la. Depois, um aviso mostra o progresso e, quando a atualização estiver pronta, o botão {{label:Updater.RestartNow}}. O Studio nunca reinicia sozinho. Se um separador puder ter alterações por guardar, o botão não reinicia o Studio: guarde as alterações e prima-o novamente. Sem o botão, no Linux e no macOS a nova versão arranca da próxima vez que abrir o Studio. No Windows ainda não está instalada, e o Studio volta então a propô-la.
