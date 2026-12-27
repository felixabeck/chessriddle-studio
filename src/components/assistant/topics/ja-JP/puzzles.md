---
id: puzzles
title: パズルとタクティクスのトレーニング
summary: ChessRiddle のオンライントレーニングまたはオフラインのパズルデータベースでタクティクスを解きます。
source: 2d4ef8ea80d2d71b
---

パズルを始めるには、[[page:new-tab]] を開いて「{{label:Home.Card.Puzzle.Title}}」をクリックします。

ChessRiddle のトレーニングが使えるときは、パズルパネル上部の出題元の選択で {{label:Puzzle.Source.ChessRiddle}} と「{{label:Puzzle.Source.Offline}}」を切り替えられます（「{{label:Puzzle.Source.UseOffline}}」をクリックすると、オフラインのパズルに直接進みます）。ここでは「{{label:Puzzle.Source.Lessons}}」も選べます。この選択は、ChessRiddle のトレーニングが使えないときも表示されます。

**{{label:Puzzle.Source.ChessRiddle}}** には、接続した ChessRiddle アカウントが必要です（パズルパネルから直接、または [[page:accounts]] で接続できます）。
- モードのメニューで「{{label:Training.Tactics}}」「{{label:Training.Positional}}」「{{label:Training.Mixed}}」「{{label:Training.Mistakes}}」のいずれかを選びます。ポジショナルのパズルは、ちょうど 1 手で答えます。
- 「{{label:Training.Mixed}}」では、まずパズルがタクティクスかポジショナルかを判断します。判断を間違えると、その回答は不正解になります。設定の「{{label:Training.Settings.PositionalPercentage}}」で、ミックスに含まれるポジショナルのパズルの割合を決めます。
- 3 つのモードでは、頭の中で盤を見る練習をします。必要な情報は、トレーニング欄の下のパネルにあります。回答を送ると、そこにエンジンが表示されます。
  - {{label:Training.PreMoves}}: パネルに直前に指された手が並びますが、盤にはそれより前の局面が表示されたままです。それらの手の後の局面を解きます。
  - {{label:Training.Pieceless}}: 盤は空で、パネルに駒が並びます。「{{label:Training.ShowPieces}}」で駒を表示します。
  - {{label:Training.OpeningBlunder}}: 「{{label:Training.OpeningMoves}}」の一覧のうち 1 手が相手のミスです。その手を選び、とがめる手を入力します。「{{label:Training.ShowOpeningMoves}}」で盤が一覧に合わせて動きます。一覧の上の「{{label:Training.Opening.All}}」で、1 つのオープニングや変化だけを練習できます。
  - パネルの見出しの「{{label:Training.Voice.TurnOn}}」で、音声が手や駒を読み上げます。`Space` で再生と一時停止をします。手を入力するまでは、矢印キーで一覧を順にたどれます。
  - 駒や手を表示したりヒントを求めたりすると、その回答はレーティングの対象外になります。
- 「{{label:Training.Evaluation.Mode}}」では手を指しません。盤の横のバーまたはパネルの数字で、エンジンの評価値を -5 から +5 の範囲で見積もります。プラスは白が有利という意味です。実際の値の 40% までのずれが許され、0.7 ポーン分までのずれは常に許されます。ここでは「{{label:Training.Settings.ShowMoves}}」はレーティングに影響しません。
- 「{{label:Training.Conversion.Mode}}」では、自分がはっきり優勢です。「{{label:Training.Resistance.Mode}}」では劣勢です。最も強い手を見つけます。どちらもちょうど 1 手で答え、最善手より 1 ポーン分まで劣ってもかまいません。どちらもポジショナルのレーティングの対象です。
- ポジショナルのパズル、または「{{label:Training.Evaluation.Mode}}」「{{label:Training.Conversion.Mode}}」「{{label:Training.Resistance.Mode}}」のパズルの後は、chessriddle.com に文章があれば、「{{label:Training.Explanation.Title}}」が解答が成り立つ理由を言葉で説明します。横の手をクリックすると盤で確認できます。タクティカルパズルの解説は、最初の手が間違っていた場合か、手を入力せずに「{{label:Training.ShowSolution}}」を選んだ場合にだけ表示されます。
- 盤で両者の手を入力し、手順を送信します。
- AI 接続があれば、「{{label:Training.CoachFeedback}}」で、現在の一連のパズルをコーチに見てもらえます。コーチは、送信したすべての手順と、失敗した理由を見ます。パズルの後には短いメモを書けます。間違えた後は「{{label:Training.Note.Title}}」、解けた後は「{{label:Training.Note.Add}}」をクリックするか、`N` を押します。設定で「{{label:Training.Settings.AskNote}}」をオンにすると、間違えたパズルの後に次へ進むときメモが自動で開きます。「{{label:TrainingRun.Skip}}」でメモを書かずに進めます。メモを保存しても、コーチは動き始めません。頼めば、コーチがこのメモを書いたり、変更したり、削除したりすることもできます。いつでも、1 週間やほかの期間のトレーニングの振り返りを頼めます。コーチには、その前の期間と比べた結果、すべてのメモ、間違えたパズルが渡されます。ChessRiddle アカウントを接続していれば、chessriddle.com、アプリ、別のコンピューターの Studio で解いたパズルも含まれます。レート対象の対決も含まれ、終了したアリーナは別に表示されます。Riddle Streak とレート対象外の対決は含まれません。コーチがパズルに触れたときは、番号をクリックすると分析盤で開きます。
- 「{{label:Training.Settings.Title}}」をクリックすると、「{{label:Training.Settings.Difficulty}}」「{{label:Training.Settings.Motif}}」「{{label:Training.Settings.ShowSolutionLength}}」「{{label:Training.Settings.ShowTimer}}」「{{label:Training.Settings.TimerMode}}」を選べます。
- 「{{label:Training.Shortcuts.Title}}」をクリックする（または `?` を押す）と、トレーニングのキーボードショートカットが表示されます。

**{{label:Puzzle.Source.Offline}}** は、[[setting:puzzles-directory]] に保存したローカルのパズルデータベースを使います。
- データベースのドロップダウンを開き、「{{label:Common.AddNew}}」を選ぶと、カタログからパズルデータベースをダウンロードできます。「{{label:Puzzle.ChooseLocalFolder}}」をクリックすると、ローカルのフォルダーを選べます。
- 「{{label:SideBar.Settings}}」（歯車のアイコン）をクリックすると、「{{label:Puzzle.RatingRange}}」を設定し、「{{label:Puzzle.Theme}}」で絞り込み、「{{label:Puzzle.Progressive}}」「{{label:Puzzle.HideRating}}」「{{label:Puzzle.JumpToNextPuzzleImmediately}}」「{{label:Puzzle.TrackPuzzleTime}}」を切り替えられます。
- 「{{label:Training.ReplyLabel}}」（{{label:Training.Reply.Instant}}、{{label:Training.Reply.Normal}}、{{label:Training.Reply.Slow}}）は、手を指した後、Studio が相手の応手を指すまでの待ち時間を決めます。「エンドゲーム」タブと同じ設定です。
- 選んだパズルデータベースは「{{label:Puzzle.DeleteDatabase}}」で削除します。
- AI 接続があれば、パーソナルコーチは各パズルの最初の結果を読めます：指した手、ヒントまたは表示した解答、そして時間。

**{{label:Puzzle.Source.Lessons}}** では、ノートのうち局面のあるレッスンを、フラッシュカードのように練習します。
- 盤には局面と手番だけが表示されます。レッスンのタイトルは、答えを見るまで隠れています。
- 局面をよく考えてから 1 手指します。「{{label:LessonTraining.Reveal}}」をクリックするまで盤はロックされます。手順のないレッスンでは、すぐに「{{label:LessonTraining.Reveal}}」へ進みます。
- 答えを見ると、タイトル、メモ、保存した手順が表示されます。自分の手は変化として加わり、レッスンの手と同じだったかどうかも分かります。盤は再び動かせるようになり、エンジンが始まります。
- 「{{label:Board.Practice.Again}}」「{{label:Board.Practice.Hard}}」「{{label:Board.Practice.Good}}」「{{label:Board.Practice.Easy}}」で自己評価するか、1～4 を押します。覚えたレッスンは出る回数が減ります。「{{label:Board.Practice.Again}}」と評価したレッスンは、同じセッションの後のほうでまた出ます。
- 上部で「{{label:LessonTraining.AllGroups}}」またはレッスンのグループを 1 つ選びます。
