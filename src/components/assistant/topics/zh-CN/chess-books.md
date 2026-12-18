---
id: chess-books
title: 国际象棋书籍 (PDF)
summary: 在棋盘旁打开 PDF 格式的国际象棋书籍，点击棋图把局面放到棋盘上并进行分析。
source: d92cada682162fe9
---

要打开国际象棋书籍，请选择 {{label:Menu.File}} -> {{label:Menu.File.OpenBook}}，或在 [[page:new-tab]] 中点击 {{label:Home.Card.OpenBook.Button}}，然后选择一个 PDF 文件。书籍会在分析标签页中打开：左侧是棋盘，右侧的 {{label:Board.Tabs.Book}} 面板显示书页。Studio 会记住你看到的页码，重启后也一样。

- {{label:Book.FitPage}}会显示一整页，滚动滚轮即可翻页。{{label:Book.FitWidth}}会把所有页面显示为一个长列表。按住 Ctrl（Mac 上为 Cmd）并滚动滚轮可缩放，也可以使用带放大镜的按钮。
- 最近读过的书会连同你读到的页码显示在 [[page:new-tab]] 的列表中，也在{{label:Home.Library.Books}}下。点击一本书即可从那里继续阅读。
- {{label:Book.Contents.Title}}会打开书的目录，{{label:Book.Search.Open}}可在书中查找文字，前提是 PDF 中含有这些内容。扫描的书没有可搜索的文字。
- Studio 会自动找到每页上的棋图。把指针移到棋图上可以看到它的边框，点击即可打开。
- 如果某个棋图没有边框，请点击 {{label:Book.SelectDiagram}} 并在它周围画一个框。
- 对话框会显示识别出的局面。请与书本对照，必要时修正格子，选择轮到哪一方走棋，然后点击 {{label:Book.Dialog.Analyse}}。如果书中的棋盘是从黑方视角印刷的，请先点击 {{label:Book.Dialog.TurnBoard}}。
- 该局面会替换此标签页棋盘上的对局。如果该对局有未保存的更改，Studio 会先询问。
- 识别在本机上进行，不需要 AI 连接。在 [[settings-category:coach]] 中设置 AI 连接后，对话框也可以用 AI 识别棋图。首次识别前，Studio 会说明会发送什么。
- 有 AI 连接时，{{label:Book.Dialog.AnalyseWithMoves}} 还会读取书中在该图之后给出的着法，读取所在页面，正文延续时也读取下一页。Studio 会检查每一步：无法走出的着法会结束它所在的变化，并保留为注释“书中不清楚”。第一次读取前，Studio 会说明发送的内容。
- 如果书籍文件被移动或重命名，面板会提供 {{label:Book.OpenAgain}}。
