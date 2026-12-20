---
id: chess-books
title: チェスの本（PDF）
summary: チェスの本の PDF を盤の横に開き、ダイアグラムをクリックしてその局面を盤に並べ、分析します。
source: d92cada682162fe9
---

チェスの本を開くには、{{label:Menu.File}} -> {{label:Menu.File.OpenBook}} を選ぶか、[[page:new-tab]] で「{{label:Home.Card.OpenBook.Button}}」をクリックし、PDF ファイルを選びます。本は分析タブで開きます。左に盤、右の「{{label:Board.Tabs.Book}}」パネルにページが表示されます。Studio は読んでいたページを、再起動後も覚えています。

- 「{{label:Book.FitPage}}」は 1 ページ全体を表示し、ホイールでページをめくります。「{{label:Book.FitWidth}}」はすべてのページを 1 つの長い一覧で表示します。Ctrl（Mac では Cmd）を押しながらホイールを回すか、虫めがねのボタンを使うと、拡大・縮小できます。
- 最近の本は、読んでいたページと一緒に [[page:new-tab]] の一覧に表示されます。「{{label:Home.Library.Books}}」でも見られます。クリックすると続きから読めます。
- 「{{label:Book.Contents.Title}}」は本の目次を開き、「{{label:Book.Search.Open}}」は本の中の文字を探します。どちらも PDF に情報がある場合に使えます。スキャンした本には検索できる文字がありません。
- Studio は各ページのダイアグラムを自動で見つけます。ダイアグラムにポインターを重ねると枠が表示されるので、クリックします。
- ダイアグラムに枠が出ないときは、「{{label:Book.SelectDiagram}}」をクリックして、その周りを囲みます。
- ダイアログに、Studio が認識した局面が表示されます。本と見比べ、必要ならマスを直し、手番を選んで「{{label:Book.Dialog.Analyse}}」をクリックします。本が黒側から見た盤を載せている場合は、先に「{{label:Book.Dialog.TurnBoard}}」をクリックします。
- その局面が、このタブの盤の対局と入れ替わります。その対局に保存していない変更があれば、Studio が先に確認します。
- 認識はこのコンピューターで行われ、AI 接続は不要です。[[settings-category:coach]] に AI 接続があれば、ダイアログで AI にダイアグラムを読み取らせることもできます。最初の読み取りの前に、Studio が送信する内容を知らせます。
- AI 接続があれば、「{{label:Book.Dialog.AnalyseWithMoves}}」で、ダイアグラムの後に本が示す手も読み取ります。対象はそのページと、文章が続く場合は次のページです。Studio はすべての手を確認します。指せない手があるとその手順はそこで終わり、その手は「本で不明瞭な手」というコメントとして残ります。最初の読み取りの前に、Studio が送信する内容を知らせます。
- 本のファイルが移動されたり名前が変わったりしたときは、パネルに「{{label:Book.OpenAgain}}」が表示されます。
