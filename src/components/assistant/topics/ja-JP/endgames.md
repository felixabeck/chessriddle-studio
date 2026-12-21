---
id: endgames
title: エンドゲームのトレーニング
summary: 理論的なエンドゲームを Studio 相手に指します。Studio はすべての手をエンドゲームテーブルで確認します。
source: 5dccc0c9b8c936f4
---

エンドゲームを練習するには、[[page:new-tab]] を開いて「{{label:Home.Card.Endgames.Title}}」をクリックします。1 種類を除くすべてのエンドゲームテーブルが Studio に入っているので、このタブはオフラインで動きます。「{{label:Endgames.Family.RookPawnRook}}」のテーブルは一度だけダウンロードします。

右側のパネルで練習する内容を選びます。
- {{label:Endgames.FamilyLabel}}: {{label:Endgames.Family.KingPawnKing}}、{{label:Endgames.Family.QueenPawn}}、{{label:Endgames.Family.RookPawn}}、{{label:Endgames.Family.BishopKnightMate}}、{{label:Endgames.Family.QueenRook}}、{{label:Endgames.Family.RookPawnRook}}から選びます。
- {{label:Endgames.RoleLabel}}: 「{{label:Endgames.Attacker}}」では、勝ちの局面から実際に勝ちます。「{{label:Endgames.Defender}}」では、ポーンまたは駒が 1 つ少ない引き分けの局面で、引き分けを守り切ります。「{{label:Endgames.Family.BishopKnightMate}}」と「{{label:Endgames.Family.QueenRook}}」には守る側の役割がありません。
- {{label:Endgames.LevelLabel}}: {{label:Endgames.Level.Easy}}、{{label:Endgames.Level.Medium}}、{{label:Endgames.Level.Hard}}、{{label:Endgames.Level.Any}}から選びます。難しい局面ほど、結果を保つ手が 1 つしかない場面と、結果を台無しにする手が多くなります。ポーンがそのまま進んで昇格できる局面は、最も易しいレベルにだけ出ます。
- {{label:Endgames.ColourLabel}}: {{label:Endgames.White}}、{{label:Endgames.Black}}、{{label:Endgames.Random}}から選びます。自分が持つ側だけが決まります。
- {{label:Training.ReplyLabel}}: {{label:Training.Reply.Instant}}、{{label:Training.Reply.Normal}}、{{label:Training.Reply.Slow}}から選びます。手を指した後、Studio が応手を指すまでの待ち時間を決めます。

最初の手を指す前、または局面が終わった後に選択を変えると、条件に合う局面がすぐに始まります。すでに手を指している場合は、Studio が先に確認します。「{{label:Endgames.NewPosition}}」は条件に合う局面を始め、「{{label:Endgames.KeepPlaying}}」は盤の局面を続けます。その場合、新しい選択は次の局面から適用されます。

「{{label:Endgames.Family.RookPawnRook}}」を初めて選ぶと、「{{label:Endgames.NewPosition}}」の代わりに、エンドゲームテーブル（33 MB）のカードが表示されます。「{{label:Common.Install}}」をクリックすると、ダウンロードの完了後に最初の局面が始まり、その後のセッションはオフラインで動きます。「{{label:Endgames.TechniqueLabel}}」では、攻める側は{{label:Endgames.Technique.Lucena}}、守る側は{{label:Endgames.Technique.Philidor}}、{{label:Endgames.Technique.Vancura}}、{{label:Endgames.Technique.ShortSide}}を選べます。

「{{label:Endgames.NewPosition}}」をクリックし、盤で手を指します。Studio は最も粘り強い守りか、最も厳しい攻めで応じます。攻める側の Studio は勝ちを狙い続け、できる限り交換と繰り返しを避けます。

結果を台無しにする手を指すと、対局はすぐに止まり、Studio が理由を説明します。その後、次から選びます。
- {{label:Endgames.TakeBack}}: その手を取り消して、別の手を試します。
- {{label:Endgames.ShowMove}}: その手を取り消し、正しい手を矢印で表示します。この局面は解けなかったものとして数えられます。
- {{label:Endgames.NewPosition}}: この局面をやめます。

局面は、結果が確実になると解けたことになります。攻める側は、チェックメイトしたとき、または駒の構成が変わっても勝ちが残るときです。守る側は、規則により引き分けになったとき、駒の構成が変わっても引き分けが残るとき、Studio にもう試す手段がないとき、または 40 手守り切ったときです。「{{label:Endgames.NextPosition}}」で次の局面に進み、「{{label:Endgames.Analyse}}」で手順を分析盤に開きます。

上部の数字は、このセッションの結果を示します: {{label:Endgames.Results.FirstTry}}、{{label:Endgames.Results.WithTakeBacks}}、{{label:Endgames.Results.NotSolved}}。

AI 接続があれば、パーソナルコーチは各局面の結果を読めます：指した手、待った、表示した手。
