---
id: coach-notebook
title: コーチ: 自分のノート
summary: 自分のチェスの原則、局面のレッスン、学習メモ、ミスの集計付きの対局メモを Studio に保存します。毎日のバックアップと Markdown へのエクスポートもあります。
source: f44b097d5d4167ff
---

[[page:coach]]（{{label:SideBar.Coach}}）を開いて [[page:coach-notebook]]（{{label:Coach.Section.Notebook}}）に切り替えると、自分のチェスの原則、局面のレッスン、学習メモ、対局メモを 1 か所にまとめられます。ノートは最初は空で、このコンピューターに残り、AI 接続なしで使えます。AI 接続を使うと、パーソナルコーチへの質問などと一緒に、ノートの一部が AI の提供元に送られます。送られる内容は、トピック「コーチと AI 接続」に一覧があります。

ノートには 4 つのタブがあり、それぞれ件数が表示されます。
- {{label:Coach.Notebook.Tab.Principles}}: 対局で守りたいルールや習慣です。的のボタンで、最大 5 つの原則を重点項目にできます。重点項目の原則のカードには、塗りつぶされた的と「{{label:Coach.Notebook.Badge.InFocus}}」が表示され、カードの場所は変わりません。一覧を読み込むときは、重点項目の原則が先に並びます。Studio のおすすめは 3 つほどです。原則をアーカイブすると重点項目から外れます。原則には、それを評価した最新 10 件の対局メモのうち、何局で守れたかが表示されます。
- {{label:Coach.Notebook.Tab.Lessons}}: 重要な局面と、任意の手順とメモです。レッスンのカードで「{{label:Coach.Notebook.Action.OpenInAnalysis}}」をクリックすると、その局面と手順が新しい分析タブで開きます。「{{label:LessonTraining.TrainLessons}}」をクリックすると、局面のあるレッスンを、タイトルを隠して「{{label:Puzzle.Source.Lessons}}」で練習します。
- {{label:Coach.Notebook.Tab.Notes}}: 自由な形式の学習メモ、振り返り、覚え書きです。
- {{label:Coach.Notebook.Tab.GameNotes}}: 対局のまとめ、手から学んだ点、原則の評価、ミスの集計です。

「{{label:Coach.Notebook.Action.New}}」をクリックすると原則、レッスン、メモを作成し、カードの「{{label:Coach.Notebook.Action.Edit}}」で変更します。
- 任意のグループ名を付けると、カードがグループの見出しごとに並びます。グループのない項目が先に表示されます。既存のグループ名は候補として出ます。
- レッスンでは、局面の横の盤で「{{label:Coach.Notebook.Dialog.LineLabel}}」の手を指すか、欄に入力します。「{{label:Coach.Notebook.Dialog.TakeBack}}」で最後の手を消します。
- メモは簡単な記法を使ったテキストで書きます。段落、`-` と `1.` の箇条書き、`**太字**`、`*斜体*`、バッククォートで囲んだコードが使えます。
- 検索欄では、タイトル、メモ、グループ、出典で絞り込めます。
- 使わなくなった項目は「{{label:Coach.Notebook.Action.Archive}}」で隠し、「{{label:Coach.Notebook.ShowArchived}}」をオンにして表示し、「{{label:Coach.Notebook.Action.Restore}}」で戻します。「{{label:Coach.Notebook.Action.Delete}}」は一度確認してから完全に削除します。

分析盤の局面を保存するには、上部バーの「{{label:Board.Action.More}}」を開き、「{{label:Board.Action.SavePositionToNotebook}}」を選びます。Studio は、選んだ局面、盤の向き、その後の最大 10 手、対局の情報から取った出典を入力します。対局は変わりません。

レッスンには、本やオンラインコースのスクリーンショットなど、局面の画像を付けられます。
- レッスンのダイアログで「{{label:Coach.Notebook.Picture.Paste}}」をクリックする（または文字の入力欄の外で Ctrl/Cmd+V を押す）か、「{{label:Coach.Notebook.Picture.Choose}}」で JPEG、PNG、WebP ファイルを選びます。画像は、AI 接続がなくても、レッスンと一緒にこのコンピューターに保存されます。レッスンに局面ができるまで、カードに画像が表示されます。「{{label:Coach.Notebook.Picture.Remove}}」で画像を外します。
- 自分で盤に局面を作るには、「{{label:Coach.Notebook.Dialog.SetUpPosition}}」をクリックします。盤の横から駒をドラッグして置き、駒を取り除くには盤の外にドラッグします。「{{label:Coach.Notebook.Dialog.SideToMove}}」を選び、「{{label:Coach.Notebook.SetUp.Apply}}」をクリックします。写している間、画像は盤の横に表示されます。
- AI 接続があれば、接続の名前が付いたボタンをクリックして局面を読み取れます。画像から手番が分からないときは、先に「{{label:Coach.Notebook.Dialog.SideToMove}}」を設定します。読み取りにはその選択が使われます。ある接続に初めて画像を送る前に、Studio が一度確認します（{{label:Coach.Notebook.Picture.Notice.Title}}）。
- 局面は「{{label:Coach.Notebook.Dialog.PositionLabel}}」に入り、「{{label:Common.Undo}}」で欄の前の内容に戻ります。読み違えた駒は、この欄か「{{label:Coach.Notebook.Dialog.SetUpPosition}}」で直します。

AI 接続があれば、トレーニングの文書など、ほかの場所にあるメモをノートに取り込めます。
- 「{{label:Coach.Notebook.Menu.Label}}」メニューを開き、「{{label:Coach.Notebook.Menu.Import}}」を選びます。Word 文書（.docx）、テキストファイル（.txt）、Markdown ファイル（.md）を選ぶか、文章を貼り付けます。PDF ファイルはインポートできません。Word 文書の画像は、文章の中で `[picture 1]`、`[picture 2]` のようになり、文章と一緒には送信されません。インポート中、Studio は 1 つの文書につき最大 200 枚の画像を小さなコピーとして保持します。
- ダイアログには、文章の量と、いくつの部分に分けて読むかが表示されます。接続の名前が付いたボタンをクリックするまで、何も送信されません。クリックすると、文章が部分ごとにその提供元に送られます。その接続がまだコーチの確認事項に同意していないときは、ダイアログに先に「{{label:PersonalCoach.ShowNotice}}」が表示されます。
- モデルは、あなたの言葉のまま、メモを原則、レッスン、メモに分け、練習の方法が書かれていればトレーニング計画を提案します。自分の助言は加えません。画像の盤についての提案には、その画像が表示されます。クリックすると大きくなります。
- 次に Studio が、すでにノートにある提案と、文章に 2 回出てくる提案の 2 つ目以降に印を付けます。これらは最初はオフで、1 つ目はノートにすでにない限りオンのままです。モデルも、同じ内容の提案や矛盾する提案に、理由を添えて印を付けます。「{{label:Coach.Import.SkipCompare}}」をクリックすると、モデルの印なしで確認画面を開きます。
- 確認画面では、提案ごとにオン・オフを切り替え、「{{label:Coach.Import.Review.Edit}}」でタイトル、メモ、グループ、種類を変えられます。提案された計画は「{{label:PersonalCoach.Proposal.Review}}」で確認し、取り込まれなかったものは「{{label:Coach.Import.Review.NotImported}}」で確認します。
- このような提案に局面を付けるには、接続の名前が付いた提案のボタンをクリックするか、提案の上のボタンですべての画像の局面を一度に読み取ります。画像がその提供元に送られるのはこのときだけで、1 枚ずつです。「{{label:Common.Stop}}」で読み取りを終えます。読み取った局面は、画像の横の小さな盤に表示されます。「{{label:Coach.Notebook.Dialog.PositionLabel}}」「{{label:Coach.Notebook.Dialog.SideToMove}}」「{{label:Coach.Notebook.Dialog.FlipBoard}}」で直し、「{{label:Coach.Import.Picture.Use}}」をクリックすると、提案はその局面で開くレッスンになります。「{{label:Coach.Import.Picture.NoPosition}}」は提案をそのまま残し、「{{label:Coach.Import.Picture.UseAll}}」は読み取った局面をすべてそのまま使います。このインポートでは、Studio は画像を保存しません。レッスンに残るのは局面だけです。
- 「{{label:Coach.Import.Save.Button}}」は、オンの提案をすべて一度に自分の項目として保存します。出典には、インポート、ファイル名（または貼り付けた文章）、日付が入ります。それまでは何も保存されず、確認画面を閉じるときは一度確認されます。

分析盤から、対局を変えずに対局メモを書けます。
- 「{{label:Board.Action.More}}」を開いて「{{label:Board.Action.GameNote}}」を選ぶと、開いている対局のメモを書いたり編集したりできます。
- 「{{label:Board.Analysis.Report}}」パネルの重要な場面で「{{label:Board.Analysis.Report.Note}}」をクリックすると、その手について入力済みの学んだ点を追加します。
- メインラインの手を右クリックし、「{{label:Coach.Notebook.GameNote.AddTakeaway}}」を選ぶと、その手の学んだ点を追加します。枝の手順の手にはこの項目がありません。
- 「{{label:Coach.Notebook.GameNote.ConclusionLabel}}」を書き、メインラインの手または対局全体について「{{label:Coach.Notebook.GameNote.TakeawaysLabel}}」をミスの種類と一緒に追加し、重点項目の原則を自分で「{{label:Coach.Notebook.GameNote.Kept}}」「{{label:Coach.Notebook.GameNote.Broken}}」「{{label:Coach.Notebook.GameNote.NotRated}}」のいずれかにします。
- 最初は、表示言語で 4 種類のミスが用意されています: {{label:Coach.Notebook.GameNote.DefaultCategory.OwnCandidateMissed}}、{{label:Coach.Notebook.GameNote.DefaultCategory.OpponentCandidateMissed}}、{{label:Coach.Notebook.GameNote.DefaultCategory.CalculationError}}、{{label:Coach.Notebook.GameNote.DefaultCategory.EvaluationError}}。メモのダイアログまたは集計の横の「{{label:Coach.Notebook.GameNote.ManageCategories}}」で、カテゴリーの追加、名前の変更、並べ替え、削除ができます。名前を変えても数はそのまま残ります。削除すると、学んだ点の文章は残り、カテゴリーだけが空になります。
- 対局メモは、ファイルやデータベースの場所ではなく、対局の手に結び付いています。同じ手の 2 つの対局は 1 つのメモを共有します。後で対局の手を変えると、変えた対局はメモなしになり、元のメモは「{{label:Coach.Notebook.Tab.GameNotes}}」に残ります。

AI 接続があれば、自分で注釈を付けた対局を、書き直さずに対局メモにできます。
- 「{{label:Coach.Notebook.Tab.GameNotes}}」タブで「{{label:Coach.GameImport.Entry}}」をクリックし、「{{label:Coach.Section.MyGames}}」の対局のソースを選びます。接続がまだコーチの確認事項に同意していないときは、ダイアログに先に「{{label:PersonalCoach.ShowNotice}}」が表示されます。
- Studio は、このコンピューターで、そのソースの新しい対局を 2,000 局まで調べます。読むのは、自分の対局で、自分のコメントが 40 文字以上あるものだけです。すでに対局メモのある対局は除き、同じ手の 2 つの対局では新しいほうだけを読みます。対局全体が長すぎて送れないときは、メインラインをそのコメントすべてと一緒に送り、枝の手順は省きます。コメントを含めたメインラインが長すぎる対局は、コメントなしで送るのではなく、除きます。ダイアログには、調べた対局の数と、除いた理由が表示されます。
- 接続の名前が付いたボタンをクリックするまで、何も送信されません。クリックすると、各対局が、手、対局の情報、コメントと一緒に 1 局ずつその提供元に送られます。1 回に最大 200 局です。「{{label:Coach.GameImport.Stop}}」で止められ、それまでに読んだ対局は確認画面に残ります。
- モデルは、コメントに書かれたことだけを使います。まとめと学んだ点をあなたの言葉で書き、自分の評価や助言は加えません。学んだ点にミスの種類が付くのは、コメントからはっきり分かるときだけです。過去の対局に原則の評価は付きません。
- 「{{label:Coach.GameImport.Review.Title}}」で、提案されたメモごとにオン・オフを切り替え、まとめと学んだ点を編集します。下の一覧には、メモにする内容がなかった対局と、読めなかった対局が表示されます。
- 保存ボタンは、オンのメモをすべて一度に保存します。それまでは何も保存されません。既存の対局メモが上書きされることはなく、オンのメモや編集中のメモがある間は、確認画面を閉じるときに一度確認されます。次回は、まだ読み取っていない対局から続きます。メモにする内容がなかった、またはメモをオフにしたために対局メモがない読み取り済みの対局は、除外されて数が表示されます。もう一度読み取るには「{{label:Coach.GameImport.IncludeRead}}」にチェックを入れます。

AI 接続があれば、1 局 1 行の記録表など、対局についての別の記録も対局メモにできます。
- 「{{label:Coach.Notebook.Tab.GameNotes}}」タブで「{{label:Coach.SheetImport.Entry}}」をクリックし、対局のソースを選び、次に Word、テキスト、Markdown のファイルを選ぶか、文章を貼り付けます。
- 接続の名前が付いたボタンをクリックするまで、何も送信されません。クリックすると、記録表が部分ごとにその提供元に送られます。モデルは、各対局についてあなたが書いたことを写すだけです。書かれている日付、対戦相手、色、結果、まとめとしての対局についての文章全体、そして文章に出てくる手ごとの学んだ点です。
- Studio は、日付、対戦相手、色、結果を使って、このコンピューターの自分の対局から該当する対局を探します。対局は送信されません。複数の対局が当てはまるときは 1 つ選び、保存するまで選び直せます。日付のない項目は、新しい対局の中で当てはまるものが 1 局だけのときに限り対応付けられます。自分の対局が見つからない項目は保存されません。
- 「{{label:Coach.SheetImport.Review.Title}}」で、メモごとにオン・オフを切り替えて編集します。対局にすでに対局メモがあるときは、その下に文章が追加され、確認画面に結果が表示されます。すでにメモにある文章は追加されず、メモの残りはそのままです。

「{{label:Coach.Notebook.Tab.GameNotes}}」タブでは、メモを見直して傾向を見つけます。
- プレイヤー名、まとめ、学んだ点の文章で検索し、メモを編集・削除し、学んだ点の局面を小さな盤に表示できます。
- 「{{label:Common.OpenGame}}」をクリックすると、保存されている自分の対局がコメント付きで開きます。その対局を確実に見つけられないときだけ、Studio は保存された手のコピーを開きます。学んだ点の「{{label:Coach.Notebook.Action.OpenInAnalysis}}」をクリックすると、対局がその手の位置で開きます。
- 「{{label:Coach.Notebook.Tally.Title}}」は、「{{label:Coach.Notebook.Tally.WindowLast10}}」「{{label:Coach.Notebook.Tally.WindowLast30}}」「{{label:Coach.Notebook.Tally.WindowAll}}」の対局メモについて、学んだ点をカテゴリー別に数え、数字の横に棒を描きます。持ち時間の異なる対局のメモがあるときは、横のボタンで選んだものだけを数えます。この選択は、原則の評価とトレーニングの振り返りにも適用されます。

「{{label:Coach.Notebook.Menu.Label}}」メニューでは、エクスポートとバックアップの確認ができます。
- 「{{label:Coach.Notebook.Menu.Export}}」を選ぶと、有効なすべての項目、アーカイブした項目の付録、対局メモを含む 1 つの Markdown 文書を保存します。チェスの経歴を含むプロフィール、トレーニング計画とトレーニングの記録、パズルのメモも含まれます。
- Studio は、毎日、最初の変更の前にバックアップを保存し、新しい 7 つを残します。ノートの形式を更新する前には、別のバックアップもバックアップフォルダーに保存します。メニューには最新のバックアップの日付が表示されます。
- 万一ノートのファイルが壊れたときは、Studio はそれに手を加えず、2 つの復旧方法を示します。最新の有効なバックアップを復元するか、「{{label:Coach.Notebook.Recovery.StartEmpty}}」を選びます。どちらの場合も、壊れたファイルは別のコピーとして残ります。
