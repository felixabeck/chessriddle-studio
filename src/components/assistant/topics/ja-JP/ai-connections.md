---
id: ai-connections
title: コーチと AI 接続
summary: AI の提供元またはローカルモデルを接続して、コーチを使えるようにします。
source: 20317703c58b4ebd
---

コーチは、どのページでも盤でも AI 接続を使って動きます。自分のチェスのことも、Studio の使い方も質問できます。接続は [[settings-category:coach]]（{{label:Settings.AI}}）で管理します。

接続を使って、[[page:coach-notebook]]（{{label:Coach.Section.Notebook}}）のレッスンの局面を画像から読み取ることもできます。送信されるのは画像だけで、その前に接続ごとに一度、確認が表示されます。

接続を追加するには、[[settings-category:coach]] で次のいずれかを選びます。
- {{label:Settings.Coach.SignIn.ChatGpt}}: ブラウザーで ChatGPT アカウントにサインインします。ChatGPT Plus または Pro のプランが必要です。ChatGPT は、無料アカウントをほかのアプリで使うことを認めていません。
- {{label:Settings.Coach.SignIn.Grok}}: デバイスコードを使って Grok にサインインします（非公式）。
- {{label:Settings.Coach.Connections.Add}}: OpenAI 互換のベースアドレスと、必要なら API キーを入力します。OpenAI、Google Gemini、DeepSeek、Qwen、OpenRouter、Ollama、LM Studio のプリセットがあります。コーチは質問のたびに、あなたの言葉とは別に 20,000 トークン以上を送信します。そのため、Ollama や LM Studio のローカルモデルには 64,000 トークン以上のコンテキスト長が必要です。これはそのプログラムで設定します。それより小さいと、質問が失敗するか、モデルが内容の一部を見られません。

キーとサインインの認証情報は、コンピューターのシステムキーリングに保存されます。接続を 1 つ以上保存すると、コーチが「{{label:Menu.Help}}」メニュー（{{label:Navigation.AskCoach}}）とナビゲーション行（{{label:Navigation.AskCoach}}）に表示されます。

接続、モデル、思考レベルは [[setting:coach-model]]（{{label:Settings.Coach.Model}}）で選びます。コーチはこの選択で回答します。「{{label:Coach.Send}}」の横のモデルボタンに回答するモデルが表示され、そこで同じ選択を変えられます。その横に「{{label:Coach.NewConversation}}」があります。

接続の「{{label:Settings.Coach.Connection.Check}}」で動作を確認し、利用できるモデルを一覧表示します。「{{label:Settings.Coach.Connection.Remove}}」で接続を削除します。

分析盤でコーチを使うには、次のようにします。
- 「{{label:Board.Tabs.Coach}}」タブを開きます（または「{{label:Settings.Keybinds.Actions.COACH_TAB}}」のショートカットを押します）。
- コーチが分析の手順を確かめるには、ローカルのチェスエンジンが必要です。使うエンジンを [[setting:coach-engine]]（{{label:Settings.Coach.Engine}}）で選ぶか、[[page:engines]]（{{label:SideBar.Engines}}）でエンジンをインストールします。
- 盤の局面、対局全体、トレーニングについて質問します。コーチがエンジンで局面を確かめるのは、質問に必要なときだけです。
- コーチの回答にある手順は、ポインターを重ねるかクリックすると、対局を変えずに小さな盤で確認できます。手順の横の「{{label:Coach.InsertLine}}」をクリックすると、変化として挿入します。

コーチが知っていることと、できること：
- コーチは、あなたのトレーニング計画と教材、ノート、トレーニングの記録と振り返り、レビュー済みの対局を把握し、トレーニング、対局、上達について話し合います。レーティングには、コーチが読むレビュー済みの対局のうち、サイトと持ち時間ごとに最も新しいレーティング対局の値を使います。対局の日付も付くので、古いレーティングは古いものとして分かります。各教材については、タイトル、種類、分野、メモ、出典、シリーズ、状態、記録した時間を把握しますが、保存場所は知らされず、教材そのものを開くこともできません。教材にファイルを添付すると、コーチはその中を調べ、質問に必要な部分を読めます。
- ある AI 接続で初めて質問を送ると、コーチの確認事項が開きます。「{{label:PersonalCoach.Notice.Accept}}」をクリックすると質問が送信されます（それまでは何も送信されません）。確認事項には、その接続の提供元に送信する内容が並んでいます。同じ一覧がこのページの最後にあります。[[page:personal-coach]]（{{label:PersonalCoach.Intro.Title}}）の紹介カードの「{{label:PersonalCoach.ShowNotice}}」で前もって開くこともできます。まだ同意していない接続では、インポートのダイアログや始めた操作から開くこともできます。ある接続でコーチを使うのをやめるには、[[settings-category:coach]]（{{label:Settings.AI}}）でその接続を削除します。確認事項の文章が新しくなり、送信する内容が変わったときは、次の質問の前にコーチがもう一度確認します。紹介カードとコーチのパネルにもそのことが表示されます。
- 分析以外のページでは、上部の「{{label:Navigation.AskCoach}}」をクリックすると、横のパネルにコーチが開きます。[[page:coach]]（{{label:SideBar.Coach}}）を開くこともできます。分析盤では、「{{label:Navigation.AskCoach}}」で盤の「{{label:Board.Tabs.Coach}}」パネルが開きます。そこでも同じコーチと同じ会話です。コーチは対局も見て、エンジンで手順を確かめ、その手順を変化として挿入することもできます。手順を確かめるにはエンジンが必要です。コーチが対局の手に触れたときは、それをクリックすると盤がその手に移動します。 サイドパネル上部の「{{label:Board.SecondWindow.Move}}」を使うと、コーチは 2 つ目のウィンドウに移動し、盤やページを切り替えてもそのまま残ります。質問も回答も選択してコピーできます。会話は対局ではなくウィンドウに属します。Studio はこのコンピューターに会話を保存するので、再起動後も開いたままです。「{{label:Coach.NewConversation}}」の横の「{{label:Coach.Conversations}}」には、以前の会話が日ごとに並び、開く、名前を変える、削除する操作ができます。数が増えると検索も使えます。以前の会話を開くと、コーチは今開いている対局を読みます。
- コーチがまだあなたについてのメモを持っていない状態で、横のパネルを初めて開くと、コーチにあなたのことを知ってもらうためのカードが表示されます。「{{label:PersonalCoach.Setup.Start}}」をクリックすると、目標、使える時間、練習の方法について短い質問がいくつか始まります。どの質問も飛ばせます。その後、コーチがトレーニング計画を提案できます。「{{label:PersonalCoach.Setup.NotNow}}」でカードを閉じ、「{{label:PersonalCoach.Setup.Button}}」で後から質問を始められます。
- [[page:coach]] → {{label:Coach.Section.MyGames}} の「{{label:Coach.Insights.AskCoach}}」は、表示中の期間とフィルターの対局で何が繰り返されているかをコーチに質問します。コーチは 1 局につき 1 行、最大 100 局を読みます。[[page:coach-training]] の最新の週間の振り返りと最新の月間の振り返りでは、「{{label:Coach.Training.Review.Discuss}}」でその内容を話し合えます。どちらも AI 接続がある間だけ表示されます。
- 最近の対局、ある人との対局、あるオープニングや時期の対局など、自分が指した対局についてコーチに質問できます。コーチはレビュー済みの対局の中から探し、質問に必要な対局を、あなたのコメント、レビュー、対局メモと一緒に読みます。作業中は、対局を探していることや、どの対局を読んでいるかが表示されます。見つけられるのはレビュー済みの対局だけです。つまり、十分な長さがあり、長すぎず、レビューの対象期間に入っている対局です。コーチが回答であなたの対局に触れると、横のボタンでその対局をレビュー付きで開けます。
- まだレビューのない対局については、コーチがその理由を説明でき、レビューを頼むこともできます。一度に最大 20 局まで、12 か月より古い対局や、自動レビューがオフのときでも頼めます。エンジンがこのコンピューターのバックグラウンドで、ほかの対局より先にレビューします。後でもう一度コーチに質問して、結果を一緒に見てください。この方法でレビューできるのは、自分が指した対局だけです。
- コーチは、あなたについての記憶を [[page:coach]] → {{label:Coach.Section.Profile}}（{{label:Coach.Profile.Title}}）に保存します。プロフィールと「{{label:Coach.Profile.CoachNotesTitle}}」があり、コーチはこれらを自分で最新に保ち、すべての質問で読みます。チェスの経歴もそこにあり、質問に必要なときにコーチが読みます。あなたが頼んだとき、または話し合った後には、コーチはあなた自身のノートの項目も変更し、その項目には「{{label:Coach.Notebook.Badge.ChangedByCoach}}」という印が付きます。送った文章から教材を作ることもあります。変更を取り消すには、回答の下、または「{{label:Coach.Profile.CoachNotesTitle}}」の下の「{{label:Coach.Notebook.Changes.Action.Undo}}」をクリックします。[[page:coach]] → {{label:Coach.Section.MyGames}} の「{{label:Coach.WriteAccess.Title}}」で「{{label:Coach.WriteAccess.GameNotes}}」がオンの間は、コーチが対局メモも自動で書きます。あなたが書いたメモには追記し、あなた自身の文章を置き換えるのは同意を得た後だけです。1 つの回答で複数の変更をしたときは、「{{label:Coach.Notebook.Changes.Action.UndoAll}}」でまとめて取り消せます。
- あなたが手作業でできることは、頼めばコーチが行います。頼むだけで十分です：フォーカス中の原則、アーカイブした項目、ミスの種類、ノートの項目の削除、対局・ページ・トレーナーを開くこと、練習セッションの開始、そしてこのページの最後の一覧に挙げた Studio の設定の変更。そのほかに書き込める範囲は、「{{label:Coach.WriteAccess.Title}}」の 3 つのスイッチで決まります。最初はすべてオンです。「{{label:Coach.WriteAccess.GameComments}}」がオンの間、コーチは頼まれると、保存されている対局とレパートリーにコメント、変化、手の記号を書き込み、対局の情報を変更し、対局、変化、章、レパートリーファイルを追加します。対局メモを削除するのは「{{label:Coach.WriteAccess.GameNotes}}」がオンの間だけ、教材を変更または削除するのは「{{label:Coach.WriteAccess.Training}}」がオンの間だけです。変更は元に戻せますが、新しいレパートリーファイル、設定、どの対局を自分の対局として数えるかは除きます（設定とあなたの対局は自分で戻します）。ファイルやデータベースを削除したり、指した手を変えたり、お金を使ったり、自分の接続やスイッチを変えたりすることはありません。AI 接続の提供元に送るもの以外に、コーチが Studio の外へデータを送るのは 1 つの場合だけです。レパートリーの確認を頼むと、Studio がその局面を ChessDB に送信します。確認事項に同意するまでは何も送信しません。 レパートリーの「練習」、ChessRiddle の「トレーニング」、オフラインのパズル、エンドゲームトレーナー、座標トレーナーの練習セッションを読みます。 別の名前やほかのデータベースの対局が自分のものだと伝えると、コーチは [[page:coach]] の「{{label:Coach.YourGames.Title}}」で名前を追加するか、そのソースをオンにします。元に戻すときは、そこで自分で変更します。ChessBase の定跡ブックがある局面で何を示すかを尋ねることもできます。Coach が読むのは、オープニングエクスプローラーに追加したブック（{{label:Board.Database.OpeningBooks}}）だけです。
- 「{{label:Coach.WriteAccess.Title}}」の「{{label:Coach.WriteAccess.Training}}」がオンの間は（最初はオンです）、コーチがトレーニング計画を自分で保存します。オフのときは提案だけを行います。[[page:coach-training]]（{{label:Coach.Section.Training}}）の「{{label:PersonalCoach.Proposal.Review}}」で開いて、自分で保存します。
- 回答の下にあるスピーカー（{{label:CoachVoice.Read}}）をクリックすると、回答を音声で聞けます。初回は、音声プログラムと回答の言語の音声のダウンロードが表示されます。まだ音声のない言語もあります。回答を自動で読み上げるタイミングは [[setting:coach-read-aloud]] ({{label:Settings.Coach.ReadAloud}})、速さは [[setting:coach-voice-speed]] ({{label:Settings.Coach.VoiceSpeed}}) で設定します。音声はこのコンピューター上で動作します。
- 質問欄の横にあるマイク（{{label:CoachVoice.Input.Start}}）をクリックすると、質問を声で入力できます。もう一度クリックするか Enter キーを押すと終わります。録音は最長 2 分です。Studio は話した内容をこのコンピューター上で文字にして質問欄に入れます。そこで修正でき、自分で送信するまで送られません。録音は保存されません。

**{{label:PersonalCoach.Notice.Title}}**

{{label:PersonalCoach.Notice.EveryQuestion.Title}}:
- {{label:PersonalCoach.Notice.EveryQuestion.Conversation}}
- {{label:PersonalCoach.Notice.EveryQuestion.Pictures}}
- {{label:PersonalCoach.Notice.EveryQuestion.Profile}}
- {{label:PersonalCoach.Notice.EveryQuestion.Notes}}
- {{label:PersonalCoach.Notice.EveryQuestion.Log}}
- {{label:PersonalCoach.Notice.EveryQuestion.Calendar}}
- {{label:PersonalCoach.Notice.EveryQuestion.Materials}}
- {{label:PersonalCoach.Notice.EveryQuestion.Games}}
- {{label:PersonalCoach.Notice.EveryQuestion.Overview}}
- {{label:PersonalCoach.Notice.EveryQuestion.Page}}

{{label:PersonalCoach.Notice.LookUp.Title}}:
- {{label:PersonalCoach.Notice.LookUp.Notebook}}
- {{label:PersonalCoach.Notice.LookUp.Background}}
- {{label:PersonalCoach.Notice.LookUp.Games}}
- {{label:PersonalCoach.Notice.LookUp.Repertoire}}
- {{label:PersonalCoach.Notice.LookUp.RepertoireCheck}}
- {{label:PersonalCoach.Notice.LookUp.PracticeSessions}}
- {{label:PersonalCoach.Notice.LookUp.AccountPuzzles}}
- {{label:PersonalCoach.Notice.LookUp.TrainingOptions}}
- {{label:PersonalCoach.Notice.LookUp.Settings}}
- {{label:PersonalCoach.Notice.LookUp.StudioHelp}}
- {{label:PersonalCoach.Notice.LookUp.OwnGames}}
- {{label:PersonalCoach.Notice.LookUp.Databases}}
- {{label:PersonalCoach.Notice.LookUp.OpeningBooks}}
- {{label:PersonalCoach.Notice.LookUp.File}}
- {{label:PersonalCoach.Notice.LookUp.Engine}}

{{label:PersonalCoach.Notice.Board.Title}}:
- {{label:PersonalCoach.Notice.Board.Position}}
- {{label:PersonalCoach.Notice.Board.Repertoire}}
- {{label:PersonalCoach.Notice.Board.Review}}
- {{label:PersonalCoach.Notice.Board.Engine}}

{{label:PersonalCoach.Notice.OnStart.Title}}:
- {{label:PersonalCoach.Notice.OnStart.Job}}
- {{label:PersonalCoach.Notice.OnStart.ImportNotes}}
- {{label:PersonalCoach.Notice.OnStart.GameNotes}}
- {{label:PersonalCoach.Notice.OnStart.TrackingSheet}}
- {{label:PersonalCoach.Notice.OnStart.Picture}}
- {{label:PersonalCoach.Notice.OnStart.PracticeFeedback}}
