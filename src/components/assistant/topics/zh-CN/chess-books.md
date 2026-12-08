---
id: chess-books
title: 国际象棋书籍 (PDF)
summary: 在棋盘旁打开 PDF 格式的国际象棋书籍，点击棋图把局面放到棋盘上并进行分析。
source: bff591781dac6e36
---

要打开国际象棋书籍，请选择 {{label:Menu.File}} -> {{label:Menu.File.OpenBook}}，或在 [[page:new-tab]] 中点击 {{label:Home.Card.OpenBook.Button}}，然后选择一个 PDF 文件。书籍会在分析标签页中打开：左侧是棋盘，右侧的 {{label:Board.Tabs.Book}} 面板显示书页。Studio 会记住你看到的页码，重启后也一样。

- Studio 会自动找到每页上的棋图。把指针移到棋图上可以看到它的边框，点击即可打开。
- 如果某个棋图没有边框，请点击 {{label:Book.SelectDiagram}} 并在它周围画一个框。
- 对话框会显示识别出的局面。请与书本对照，必要时修正格子，选择轮到哪一方走棋，然后点击 {{label:Book.Dialog.Analyse}}。如果书中的棋盘是从黑方视角印刷的，请先点击 {{label:Book.Dialog.TurnBoard}}。
- 该局面会替换此标签页棋盘上的对局。如果该对局有未保存的更改，Studio 会先询问。
- 识别在本机上进行，不需要 AI 连接。在 [[settings-category:coach]] 中设置 AI 连接后，对话框也可以用 AI 识别棋图。首次识别前，Studio 会说明会发送什么。
- 如果书籍文件被移动或重命名，面板会提供 {{label:Book.OpenAgain}}。
