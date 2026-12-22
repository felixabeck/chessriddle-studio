---
id: game-report
title: 対局のレビューとレポート
summary: ローカルエンジンで対局を分析し、正確性、評価と時間のグラフ、オープニングとレパートリーの情報、重要な場面を盤で振り返ります。
source: d2ec57a4ccd58850
---

対局レポートは、本譜のすべての手をローカルのチェスエンジンで分析し、その結果を順に見られるレビューにします。

レポートを作成するには、分析盤で対局を開き、「{{label:Board.Analysis.Report}}」タブに切り替えて、「{{label:Board.Analysis.GenerateReport}}」をクリックします（または「{{label:Settings.Keybinds.Actions.GENERATE_REPORT}}」のショートカットを押します）。

「{{label:Board.Analysis.GenerateReport}}」ダイアログでは、次のことを設定します。
- ローカルの「{{label:Common.Engine}}」を選びます。インストールされていなければ、[[page:engines]] で追加します。
- 1 手ごとの探索の上限（深さ、時間、ノード数）を設定します。
- 「{{label:Board.Analysis.MarkMoves}}」で、本譜のどの手に評価の記号（`!!`、`!`、`!?`、`?!`、`?`、`??`）を付けるかを選びます。「{{label:Settings.ReviewMarks.Unmarked}}」は自分で付けた印を残します。「{{label:Settings.ReviewMarks.Unannotated}}」は、自分で注釈を付けていない対局だけに印を付けます（自分のコメントや記号が 1 つでもあれば、注釈付きの対局とみなします）。「{{label:Settings.ReviewMarks.All}}」は自分の印も置き換えます。「{{label:Settings.ReviewMarks.None}}」は印を書き込みません。レビューが付けた印を変更または削除すると、あなたの判断が優先されます。「{{label:Settings.ReviewMarks.All}}」で実行しない限り、後のレビューは削除した印を付け直しません。また、印を削除した対局は注釈付きとみなされます。レビューが付けた印とその変更が自分の印と区別されるのは、対局を保存して開き直すまでです。その後は、レビューは対局のすべての印を自分の印と同じように扱い、削除した印の記録は失われます。Studio はそれらの印を自分の印ではなく対局の印として表示します。評価値はどの場合も保存されます。「{{label:Board.Analysis.Report}}」には、対局に何が書き込まれたかに関係なく、エンジンの指摘が表示されます。同じ選択は [[setting:review-marks]] にもあり、保存済みのレビューを表示するときにも適用されます。
- 「{{label:Board.Analysis.ShowVariations}}」をオンにすると、より良い手の変化を棋譜に挿入します。
- 「{{label:Board.Analysis.AnnotateNovelties}}」をオンにすると、参照データベースから外れた最初の手に `N` の印を付けます。この機能には、[[page:library]] で選んだ、使用できる状態の参照データベースが必要です。
- 「{{label:Board.Analysis.Analyze}}」をクリックして開始します。

レポートの作成中は、進行状況のボタンからキャンセルできます。本譜を編集すると、作成中のレポートはキャンセルされます。

完了すると、「{{label:Board.Analysis.Report}}」に次の内容が表示されます。
- エンジン、探索の上限、日付を示す控えめな見出しと、その横の小さな「{{label:Board.Analysis.Report.Regenerate}}」ボタン。「{{label:Board.Analysis.GenerateReport}}」ボタンは、現在のレポートがないときだけ表示されます。
- 互角の局面から始まった対局では、スコアボードの上に 1 文の要約。互角でない局面から始まった場合、要約は表示されません。
- プレイヤー名とレーティング、主な数字としての「{{label:Board.Analysis.Accuracy}}」、「{{label:Board.Analysis.Report.AverageLoss}}」、対局の段階ごとの正確性、手の質を示す 6 つの行を載せたスコアボード。数が 0 の行は薄く表示されます。0 以外の数をクリックするとその手に移動します。項目名にポインターやフォーカスを合わせると、何を測っているかが説明されます。
- ゼロの線が入った「{{label:Board.Analysis.Report.Evaluation}}」のグラフ。ポインターやキーボードのフォーカスを合わせると説明が出ます。グラフの手にポインターを重ねると、評価値と両者の勝率が表示され、エンジンが示す場合は引き分けの確率も表示されます。半分以上の手に時計の時間があると、グラフの下に「{{label:Board.Analysis.Report.TimeUsage}}」の帯が表示されます。棒をクリックするとその手に移動します。
- オープニングの名前、新手があればその手（`N`）、あなたの側だけのレパートリー情報を示す欄。あなたの側は、[[page:accounts]] の Lichess、Chess.com、別名のアカウントとプレイヤー名を照合して決まります。一致する名前がなければ盤の手前の側になります（盤の向きを変えると手前の側も変わります）。レパートリーから外れた場所（クリックするとその局面が矢印付きで表示されます）、またはどこまで従ったかが分かります。レパートリーのファイルを完全に読み込めなかったときは、薄い文字で 1 行表示されます: {{label:Board.Analysis.Report.RepertoireIncomplete}}
- {{label:Board.Analysis.Report.KeyMoments}}: エンジンの指摘と、自分で印を付けた手を一覧表示します（自分で付けた唯一の手の印 `□` も対象です。コメントだけの手は対象外です）。興味深い手の印 `!?` は、エンジンのものも自分のものも重要な場面になりません。レビューが付けた印を変更または削除した場合は、自分の印だけが有効です。印を削除した手は外れ、変更した手は、新しい印が重要な場面に当たるときだけ残ります。「{{label:Board.Analysis.Report.ShowInaccuracies}}」をオフにすると、緩手（`?!`）だけが理由で重要な場面になった手を除きます。棋譜、数、グラフには残り、この選択は記憶されます。自分で印を付けた対局で、自分の印とエンジンの印が違うときは、行に「{{label:Board.Analysis.Report.JudgementYou}}」と「{{label:Board.Analysis.Report.JudgementEngine}}」の両方が表示されます。その印を自分で付けたことを Studio が知らないとき（取り込んだ対局や、保存して開き直した対局など）は、代わりに「{{label:Board.Analysis.Report.JudgementGame}}」と表示されます。ここでのあなたの側は、プレイヤー名だけで決まります（レパートリー情報と違い、盤の手前の側は使いません）。相手の手は、エンジンによる悪手または大悪手（`?` または `??`）か、自分で付けた `?`、`??`、`!`、`!!`、`□` がある場合だけ表示されます。その手には「{{label:Board.Analysis.Report.Tag.Opponent}}」のタグと、あなたがとがめたか見逃したかが付きます。レビューが最新の間は、手の質の 6 つの数、数からの移動、グラフは、レビュー自身の印に従います（グラフには重要な場面がそれぞれ示されます）。行をクリックすると、その手の前の局面に移動し、盤の 2 本の矢印（指された手とより良い手）がその局面から示されます。「{{label:Board.Analysis.Report.PreviousMoment}}」と「{{label:Board.Analysis.Report.NextMoment}}」で順に見たり、「{{label:Board.Analysis.Report.FilterBoth}}」「{{label:Board.Analysis.Report.FilterWhite}}」「{{label:Board.Analysis.Report.FilterBlack}}」で絞り込んだりできます。場面には「{{label:Board.Analysis.Report.Tag.TurningPoint}}」や「{{label:Board.Analysis.Report.Tag.TimeTrouble}}」などのタグと、エンジンの手順で裏付けられる場合はミスの種類も表示されます。
- 「{{label:Board.Analysis.Report.Regenerate}}」の横の「{{label:MistakePractice.Title}}」では、自分の悪手と大悪手（`?` と `??`）を 1 つずつ練習します。盤にはミスの前の局面と指された手が表示され、棋譜とエンジンは隠れたままです。より良い手を指してください。エンジンの第一候補だけでなく、レポートが緩手以下と判定しない手はすべて正解です。間違えたときは、もう一度試すか「{{label:Training.ShowSolution}}」をクリックします。Studio がどちらのプレイヤーがあなたか分からないときは、先に自分の側を選びます。最後に反対側を練習することもできます。何も保存されず、対局も変わりません。「{{label:MistakePractice.BackToGame}}」で練習を終えます。印を変更または削除した手は含まれません。
- 自分の `?!`、`?`、`??` の場面と、相手の `?` または `??` の場面では、「{{label:Board.Analysis.Report.Explain}}」をクリックすると、その局面を表示し、その場面についての質問とともに「{{label:Board.Tabs.Coach}}」を開きます。AI 接続が設定されていないときは、このボタンは表示されません。
- AI 接続があり、レビューが最新の間は、「{{label:Board.Analysis.Report.Regenerate}}」の横に「{{label:Board.Analysis.Report.Debrief}}」が表示されます。ここでは対局を一緒に振り返ります。コーチは、あなたのコメントをエンジンを見る前の自分の考えとして読み、コーチ自身の主張をエンジンで確かめ、最も重要だった 2～4 の場面を選びます。コーチのページの「{{label:Coach.WriteAccess.Title}}」で「{{label:Coach.WriteAccess.GameNotes}}」がオンの間は、それらを対局メモに書き込みます。あなたが書いたメモには追記し、あなた自身の文章を置き換えるのは同意を得た後だけです。変更は回答の下に表示され、「{{label:Coach.Notebook.Changes.Action.Undo}}」で取り消せます。対局そのものには何も書き込まれません。会話にすでにメッセージがあるときは、新しい会話を始めるか、この会話を続けるか、今はしないかを Studio が先に確認します。

Studio は、各対局の最新のレポートをこのコンピューターに保存します。対局をもう一度開くと、そのレポート、または自分の対局について Studio がバックグラウンドで作ったレポートが自動で開きます。表示されるだけで、対局には何も書き込まれず、自分の印も残ります。より良い手順には小さなエンジンのアイコンが付きます。[[setting:review-lines]]でオフにできます。その手順に手やコメントを加えると自分の変化になり、対局と一緒に保存されます。レポート全体を対局に保存するには「{{label:Board.Analysis.Report.SaveToGame}}」をクリックします。棋譜の表示オプションの「{{label:Notation.ShowEngineLines}}」と「{{label:Notation.ShowEngineMarks}}」は、レポートが加えたものを隠し、自分の変化と印は残します。レパートリーのファイルでは、レポートは自動で開きません。

後で対局を編集したときは、「{{label:Board.Analysis.GenerateReport}}」または「{{label:Board.Analysis.Report.Regenerate}}」でレポートを作り直し、レビューを更新します。
