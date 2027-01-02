---
id: coach-training
title: コーチ: 自分のトレーニング
summary: 自分のトレーニング計画、教材、分単位のセッション記録、週間・月間の振り返りを Studio に保存し、自分のルールで使えます。
source: 3b334529d3ca2b68
---

[[page:coach]]（{{label:SideBar.Coach}}）を開いて [[page:coach-training]]（{{label:Coach.Section.Training}}）に切り替えると、トレーニング計画、教材、セッションの記録、振り返りを 1 か所にまとめられます。すべて AI 接続なしで使え、必須の項目はありません。AI 接続を使わない限り、トレーニングの内容はこのコンピューターに残ります。使う場合は、パーソナルコーチに質問するたびに、その一部が AI の提供元に送られます。送られる内容は、トピック「コーチと AI 接続」に一覧があります。

計画がまだないときは、「{{label:Coach.Section.Training}}」で計画の作り方を選びます。
- {{label:Coach.Training.Setup.PlanWithCoach}}: AI 接続があるときに表示されます。横のパネルでコーチを開き、トレーニング計画作りの手伝いを頼みます。現在の会話にすでにメッセージがあるときは、先に「{{label:PersonalCoach.Start.Question.New}}」「{{label:PersonalCoach.Start.Question.Continue}}」「{{label:PersonalCoach.Start.Question.NotNow}}」から選びます。コーチは計画を提案する前に、1 週間に使える時間、目標、おおよその棋力を質問します。すでに知っている場合は質問しません。「{{label:Coach.WriteAccess.Training}}」の書き込み権限がオンの間は（最初はオンです）、コーチが計画を自分で保存し、あなたはそれを元に戻せます。オフのときは、コーチは計画を提案するだけで、計画のエディターで自分で保存します。
- {{label:Coach.Training.Setup.StartFromTemplate}}: 週に練習したい時間（1～40 時間）を入力し、「{{label:Coach.Training.Setup.UseTemplate}}」を選びます。ひな形は時間を 4 つの分野に均等に分けます: 読み（どれだけよく考えられるか？）、学習（何を知り、理解しているか？）、対局（どれだけ実戦で生かせるか？）、振り返り（自分の対局から何を学べるか？）。各自の状況は何も反映していないので、保存する前に自由に変えてください。レーティングが低いうちはたいていタクティクスの効果が大きく、レーティングが上がるほどオープニングの準備が重要になります。プランのメモで 4 つの分野を説明し、週間の質問 3 つと月間の質問 3 つも入ります。
- {{label:Coach.Training.Setup.HavePlan}}: 空の計画エディターを開き、自分の構成を最初から入力します。
- {{label:Coach.Training.Setup.NotNow}}: 今は設定を飛ばし、この選択を記憶します。「{{label:Coach.Training.Tab.Plan}}」の「{{label:Coach.Training.Plan.StartPlan}}」から、いつでも同じ質問に戻れます。

AI 接続がないときは、選択肢の下の行から「{{label:Coach.Training.Setup.OpenAiSettings}}」に進み、コーチを接続できます。

このセクションには 4 つの画面があり、見出しには「{{label:Coach.Training.Action.LogSession}}」があります。
- {{label:Coach.Training.Tab.Calendar}}: 計画と実際のトレーニングを分けて表示します。上の日には予定した課題が、その下には{{label:Coach.Training.Day.Additional}}、つまりどの課題にも属さないトレーニングが並びます。週の表示では、灰色の柱が計画です。その手前の棒が実施した分で、トレーニング分野の色で表示され、縞模様の部分が追加のトレーニングです。月の表示では、各日がトレーニングした分数に応じて、すべての日に共通の目盛りで下から塗られ、灰色の高さがその日の計画です。課題に手動で印を付けるときは、分を直せます。週は計画で決めた曜日（既定は月曜日）から始まります。その日々の下に、分野ごとの任意の週間目標と並べた記録時間（分）、分野なしの時間、合計とセッション数、その週のセッション記録（新しい順）が表示されます。レーティング、結果、連続記録は表示されません。
- {{label:Coach.Training.Tab.Plan}}: 目標、自由なメモ（休む日など、自分のルールを書く場所です）、週の開始日、任意の週間目標付きのトレーニング分野、週間と月間の振り返りの質問が表示されます。「{{label:Coach.Notebook.Action.Edit}}」をクリックすると何でも変えられます。分野の名前を変えても記録済みのセッションは残り、分野を削除するとそのセッション、課題、教材は分野なしになります。
- {{label:Coach.Training.Tab.Materials}}: 本、コース、パズル集などの教材を、任意の種類、分野、場所、メモと一緒に並べます。ウェブアドレスはクリックするとブラウザーで開き、本棚の位置などの場所は普通の文字のままです。教材に「{{label:Coach.Training.MaterialDialog.SourceLabel}}」（コースのサイトなど）と「{{label:Coach.Training.MaterialDialog.SeriesLabel}}」を付けると、同じシリーズの教材が 1 行にまとまります。「{{label:Coach.Training.MaterialDialog.StatusLabel}}」は、その教材の今の位置付けを示します: {{label:Coach.Training.MaterialStatus.Active}}、{{label:Coach.Training.MaterialStatus.Library}}、{{label:Coach.Training.MaterialStatus.Completed}}。一覧の上のボタンで、状態を 1 つずつ表示できます。Studio が自分で状態を変えることはありません。教材が多いときは、コーチに整理を頼めます。コーチはグループを提案し、同意の後に整理します。すべてを一度に元に戻せます。
- {{label:Coach.Training.Tab.Reviews}}: 案内中の振り返りと、保存した週間・月間の振り返りが新しい順に表示されます。

課題を追加するには、その日の「{{label:Coach.Training.Day.AddPlaceholder}}」に入力します。「{{label:Coach.Training.Day.More}}」では、時間（分）、分野、教材、種類も指定できます。そこで「{{label:Coach.Training.Task.Repeat}}」をオンにすると、課題は指定した最後の日まで、選んだ曜日ごとに入ります（たとえば毎週火曜日）。「{{label:Coach.Training.Action.AddEvent}}」では大会、クラブの例会、その他の予定を追加でき、1 日だけの予定は「{{label:Coach.Training.Event.RepeatsWeekly}}」で繰り返せます。1 週だけ外すには、その日の予定を「{{label:Coach.Notebook.Action.Edit}}」で開き、「{{label:Common.Delete}}」をクリックして「{{label:Coach.Training.Event.DeleteOnlyThisWeek}}」を選びます。

予定の横の「{{label:Coach.Training.Event.AddToGoogle}}」は、予定が入力された Google のページを開きます。保存はそこで行います。繰り返しの予定は、外した週も含めてすべての週が Google に渡されます。「{{label:Coach.Training.Period.Month}}」の表示では、「{{label:Coach.Training.Month.Export}}」で予定を（課題は除いて）他のカレンダーアプリ用のファイルに保存できます。その後の Studio での変更は、それらのカレンダーには反映されません。

「{{label:Coach.Training.AutoLog.Label}}」がオンなら、Studio は把握できるものを自動で記録し、課題に印を付けます。対象は、各トレーナー、接続したアカウントのラピッドとクラシカルの対局、終わった自分の対局に取り組んだ時間、そして ChessRiddle アカウントを接続している場合はウェブサイトやアプリで解いたパズルです。「{{label:Coach.Training.AutoLog.FastGames}}」をオンにすると、ブリッツとバレットの対局も加わります。2 分未満のものは 1 日分を種類ごとにまとめて数えます。動画、本、クラブでの対局はご自身で記録してください。課題には、記録された時間（分）が課題の時間に達すると印が付きます。オンライン対局では代わりに「{{label:Coach.Training.Task.GamesLabel}}」を入力できます。その場合は、短い対局でもその数に達すると印が付きます。

1 つの教材には、ファイルを 1 つ付けられます。AI 接続があるときに、教材を追加しながら「{{label:Coach.Training.MaterialDialog.FileChoose}}」で選ぶか、後から教材の「{{label:Coach.Training.Materials.File.Attach}}」で選びます。選べるのは、Word 文書（.docx）、テキストまたは Markdown ファイル（.txt、.md）、PDF、PGN ファイルです。Studio はファイルを一度だけ読み、その文章を部分に分けてこのコンピューターに保存します。ファイル自体は元の場所に残り、Studio が保存するのは名前だけで、場所は保存しません。PDF には本物の文字が必要です。スキャンしたページや画像は読めず、ダイアグラムは含まれません。ファイルを添付しても何も送信されません。質問に必要なときは、パーソナルコーチがファイルの部分を見て検索し、必要な部分を読みます。AI の提供元に送られるのは、ファイル名とその部分だけです。「{{label:Coach.Training.Materials.File.Replace}}」は代わりに別のファイルを読み込み、「{{label:Coach.Training.Materials.File.Remove}}」は保存した文章を削除します。保存した文章は、エクスポートやノートのバックアップには含まれません。エクスポートにはファイル名が載ります。

Word 文書の画像は、文章と一緒に保存されます。ダイアグラムをレッスンにするには、たとえば「ミドルゲームの章からレッスンを作って」のようにコーチに頼みます。コーチは局面を読み取り、文章の手と照らし合わせ、1 つずつ確認せずに、局面、手順、文章、元の画像の付いたレッスンを保存します。すでにあるレッスンは二重に保存されません。コーチは、はっきり読み取れなかった画像を知らせます。そのレッスンには画像と文章が残るので、局面は自分で作ります。長い文書では回答が何回かに分かれるので、「続けて」と書いてください。1 つの回答で保存したものは、すべて元に戻せます。質問に添付した画像でも同じことができ、1 枚の画像に複数の盤があってもかまいません。Studio が画像を保存するようになる前に添付した文書には、その旨が行に表示されます。「{{label:Coach.Training.Materials.File.Replace}}」でもう一度添付してください。

「{{label:Coach.Section.Training}}」のどこからでも「{{label:Coach.Training.Action.LogSession}}」をクリックすると、Studio、本、対面対局のどれで練習したかに関係なく、セッションを分単位で自分で記録できます。日付（既定は今日）、時間（分）、任意の分野、まだ完了していない任意の教材、メモを入力します。記録は後から編集・削除できます。

週間と月間の振り返りは案内されるだけで、強制されません。
- [[page:coach]] を開くと、Studio は、直前に終わった週または暦月がまだ振り返りもスキップもされておらず、計画があるか、その期間にセッションが記録されているかを確認します。案内するのは直前に終わった期間だけで、たまった過去の分は案内しません。[[page:coach]] の外では何も表示されません。
- 「{{label:Coach.Training.Review.Skip}}」を選ぶと、振り返りを書かずに案内を閉じます。振り返りを始めると、質問の横に 3 つの事実の欄が表示されます: {{label:Coach.Training.Review.Facts.Training}}（記録した時間と目標の比較）、{{label:Coach.Training.Review.Facts.OwnGames}}（このコンピューターのレビューから、レビュー済みの対局数と種類別のミス）、{{label:Coach.Training.Review.Facts.GameNotes}}（メモの数、カテゴリー別の学んだ点、守れた原則と守れなかった原則）。
- 月間の振り返りには「{{label:Coach.Training.Review.RatingsTitle}}」もあります。ラピッドや対面対局など、好きなレーティングの行を自分で入力します。ラベルと、以前の月間の振り返りの値（最大 6 つ）が横に表示されます。値を空のままにすると、その行は保存されません。
- 振り返りには、保存したときに表示されていた事実が残ります。後で編集すると回答とレーティングは更新されますが、保存した事実は書き換わりません。「{{label:Common.Delete}}」は、振り返りを削除する前に一度確認します。

トレーニングは、[[page:coach-notebook]]（{{label:Coach.Section.Notebook}}）と同じローカルデータベースにあります。「ノート」セクションの「{{label:Coach.Notebook.Menu.Label}}」から「{{label:Coach.Notebook.Menu.Export}}」を実行すると、トレーニング計画、教材、月別のセッション記録、振り返りも含まれます。毎日のバックアップと復元の方法も同じです。
