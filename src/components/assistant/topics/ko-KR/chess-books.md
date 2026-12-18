---
id: chess-books
title: 체스 책 (PDF)
summary: 체스 책을 PDF로 보드 옆에 열고, 다이어그램을 클릭해 그 포지션을 보드에 올린 뒤 분석하세요.
source: d92cada682162fe9
---

체스 책을 열려면 {{label:Menu.File}} -> {{label:Menu.File.OpenBook}}을 선택하거나 [[page:new-tab]]에서 {{label:Home.Card.OpenBook.Button}}을 클릭한 뒤 PDF 파일을 고르세요. 책은 분석 탭에서 열립니다. 왼쪽에는 보드, 오른쪽 {{label:Board.Tabs.Book}} 패널에는 페이지가 표시됩니다. Studio는 다시 시작한 뒤에도 보던 페이지를 기억합니다.

- {{label:Book.FitPage}}은 한 페이지 전체를 보여 주고 휠로 페이지를 넘깁니다. {{label:Book.FitWidth}}은 모든 페이지를 긴 목록으로 보여 줍니다. Ctrl(Mac에서는 Cmd)을 누른 채 휠을 돌리거나 돋보기 버튼으로 확대하고 축소하세요.
- 최근에 본 책은 [[page:new-tab]]의 목록에 보던 페이지와 함께 나오며 {{label:Home.Library.Books}}에도 있습니다. 책을 클릭하면 그 자리에서 이어 읽습니다.
- {{label:Book.Contents.Title}}는 책의 목차를 열고 {{label:Book.Search.Open}}은 책에서 텍스트를 찾습니다. PDF에 해당 정보가 있을 때만 됩니다. 스캔한 책에는 검색할 텍스트가 없습니다.
- Studio가 각 페이지의 다이어그램을 스스로 찾습니다. 다이어그램 위로 포인터를 옮기면 테두리가 보이며, 클릭하면 열립니다.
- 테두리가 없는 다이어그램은 {{label:Book.SelectDiagram}}을 클릭하고 그 주위에 상자를 그리세요.
- 대화 상자에 인식된 포지션이 표시됩니다. 책과 비교하고 필요하면 칸을 고친 다음, 차례를 선택하고 {{label:Book.Dialog.Analyse}}을 클릭하세요. 책이 흑 쪽에서 본 보드를 보여 주면 먼저 {{label:Book.Dialog.TurnBoard}}를 클릭하세요.
- 포지션은 이 탭 보드의 게임을 대체합니다. 그 게임에 저장하지 않은 변경 사항이 있으면 Studio가 먼저 묻습니다.
- 인식은 이 컴퓨터에서 실행되며 AI 연결이 필요 없습니다. [[settings-category:coach]]에 AI 연결이 있으면 대화 상자에서 AI로 다이어그램을 읽을 수도 있습니다. 처음 읽기 전에 Studio가 무엇을 보내는지 알려 줍니다.
- AI 연결이 있으면 {{label:Book.Dialog.AnalyseWithMoves}}가 다이어그램 뒤에 책이 제시하는 수도 그 페이지에서, 글이 이어지면 다음 페이지에서 읽습니다. Studio는 모든 수를 확인합니다. 둘 수 없는 수는 그 변화를 끝내고 "책에서 불분명" 주석으로 남습니다. 처음 읽기 전에 Studio가 무엇을 보내는지 알려 줍니다.
- 책 파일이 이동되었거나 이름이 바뀌면 패널에 {{label:Book.OpenAgain}}이 표시됩니다.
