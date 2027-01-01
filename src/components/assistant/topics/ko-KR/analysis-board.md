---
id: analysis-board
title: 분석 보드, 변형 수순, 코멘트 및 화살표
summary: 수 입력, 포지션 편집, 변형 수순 관리, 코멘트 작성, 주석 추가 및 보드에 화살표 그리기.
source: 12bd8fad2cc0c3ea
---

[[page:new-tab]]에서 {{label:Home.Card.AnalysisBoard.Title}}을(를) 클릭하거나 [[page:library]]에서 저장된 대국이나 레퍼토리를 열어 분석 보드를 시작하세요.

기물을 드래그하거나 클릭하여 수를 둡니다([[setting:move-method]]에서 설정). [[setting:text-input]] ({{label:Settings.Inputs.TextInput}})을 활성화해 SAN 기보로 수를 직접 입력할 수도 있습니다. 기보 아래의 이동 컨트롤, 방향키 또는 마우스 휠([[setting:scroll-moves]]가 켜진 경우)을 사용해 수 사이를 이동하세요.

보드 위쪽 상단 표시줄에서 보드 작업을 실행할 수 있습니다:
- {{label:Board.Action.PlayFromHere}}: 현재 포지션에서 대국을 시작합니다.
- 보드 뒤집기 (`F`): 보드 아래쪽의 백과 흑 방향을 바꿉니다.
- 저장: 대국에 저장되지 않은 변경 사항이 있고 자동 저장이 꺼져 있거나, 사용할 수 없거나(예: 임시 초안), 실패했을 때 표시됩니다.
- {{label:Board.Action.More}}: {{label:Board.Action.NewAnalysis}}(같은 탭에서 보드를 빈 보드로 교체, 저장되지 않은 변경 사항이 있으면 먼저 확인), {{label:Board.Database.Save}}(대국을 라이브러리 파일이나 데이터베이스에 저장), {{label:Board.Action.TakeSnapshot}}(현재 보드의 이미지 저장), {{label:Board.Action.EditPosition}}(기물을 배치하거나 FEN을 편집해 사용자 지정 포지션 설정) 메뉴를 엽니다.
- 실행 취소, 다시 실행 및 그려진 화살표나 칸 강조 지우기([[setting:erase-drawables]]가 꺼져 있을 때)는 [[settings-category:keybinds]]의 키보드 단축키를 사용합니다.

대국을 PGN으로 복사하려면 {{label:Board.Action.More}}에서 {{label:Board.Action.CopyPgn}}을(를) 선택하세요(`Ctrl/Cmd+K`). 데이터베이스, 라이브러리, 상대 미리보기의 대국 미리보기에서도 오른쪽 클릭 메뉴에서 {{label:Board.Action.CopyPgn}}을(를) 사용할 수 있습니다. 클립보드에서 대국이나 포지션을 열려면 {{label:Board.Action.PasteGame}}을(를) 선택하세요(보드에 포커스가 있을 때 `Ctrl/Cmd+V`, 텍스트 필드에서는 평소처럼 붙여넣기). FEN은 해당 포지션을 열고, PGN은 {{label:Board.Action.NewAnalysis}}처럼 같은 탭에서 현재 대국을 대신해 대국을 엽니다. 저장되지 않은 변경 사항이 있으면 먼저 묻고, 엔진과 배치는 그대로 유지됩니다. 클립보드에 여러 대국이 있으면 첫 번째 대국이 열리며, {{label:Home.Card.ImportGame.Button}}(으)로 모두 추가할 수 있습니다.

이전 포지션에서 다른 수를 두면 변형 수순이 만들어집니다. 기보에서 아무 수나 마우스 오른쪽 버튼으로 클릭해 {{label:Menu.PromoteVariation}}, {{label:Menu.PromoteToMainLine}}, {{label:Menu.CopyVariationPGN}}, {{label:Menu.DeleteMove}}, {{label:Menu.DeleteVariation}}, {{label:Menu.DeleteMovesAfter}}, {{label:Board.Action.PlayFromHere}}, {{label:Notation.AddDiagram}} 또는 {{label:Notation.MarkGameEndHere}}을(를) 선택하세요. 기보 헤더의 눈 버튼으로 {{label:Notation.HideMoves}}를 전환하고, {{label:Notation.ViewOptions}} 메뉴에서 {{label:Notation.TableView}}, {{label:Notation.ShowComments}}, {{label:Notation.ShowClockTimes}}, {{label:Notation.ShowEvaluations}}, {{label:Notation.ShowDiagrams}}, {{label:Notation.ShowVariations}}를 전환할 수 있습니다. {{label:Notation.ShowClockTimes}}이(가) 켜져 있으면 시계 시간이 기록된 수마다 수 뒤에 그 시간이 표시됩니다. {{label:Notation.ShowEvaluations}}이(가) 켜져 있으면 표 보기에서 엔진 평가가 있는 수마다 수 뒤에 그 평가가 표시됩니다.

변형이 많은 파일에서는 곁가지 앞의 화살표로 그 곁가지를 접을 수 있습니다. 처음 몇 수와 크기는 계속 보이므로 기보를 목차처럼 읽을 수 있습니다. 기보 머리글의 {{label:Notation.CollapseLines}}와 {{label:Notation.ExpandLines}}는 모든 곁가지를 한 번에 접거나 펼칩니다. 접힌 곁가지 안의 수로 이동하면 그 곁가지가 열립니다. 현재 수는 금색으로 채워지고, 금색 선이 그 수를 둘러싼 곁가지를 표시하며, 수 목록 위의 줄은 거기까지 오는 길을 보여 줍니다. 그중 하나를 클릭하면 해당 곁가지나 메인 라인으로 돌아갑니다.

수에 주석을 달고 코멘트를 작성하려면 {{label:Board.Tabs.Annotate}} 탭을 여세요. 수 평가 기호를 클릭하거나 숫자 1~6 키를 눌러 `!!`, `!`, `!?`, `?!`, `?`, `??`를 전환하고, 형세 및 포지션 평가 기호는 {{label:Annotate.ShowMore}}을(를) 클릭해 확인하세요. 기호 아래의 서식 있는 텍스트 편집기에서 코멘트를 작성하고 인라인 보드 다이어그램을 추가하거나 숨길 수 있습니다.

화살표를 그리거나 칸을 강조하려면 보드 위에서 마우스 오른쪽 버튼을 누른 채 드래그하세요(칸을 표시하려면 마우스 오른쪽 버튼으로 클릭). 보조 키를 누른 채 그리면 색상이 달라집니다: Shift는 {{label:Settings.Drawing.Red}}, Alt는 {{label:Settings.Drawing.Blue}}, Shift+Alt는 {{label:Settings.Drawing.Yellow}}, Ctrl(macOS에서는 Cmd)은 {{label:Settings.Drawing.Orange}}, Ctrl+Alt(macOS에서는 Cmd+Alt)는 {{label:Settings.Drawing.Cyan}}입니다. 보드 위에서 이 키 중 하나를 누르고 있으면 마우스 포인터 옆의 작은 점이 마우스 오른쪽 버튼으로 그릴 색상을 보여 줍니다. 전체 그리기 목록은 [[settings-category:keybinds]]에서 확인할 수 있습니다.

{{label:Board.Tabs.Info}} 탭에는 대국 헤더, FEN, PGN 텍스트 및 트리 통계가 표시되며, 여러 대국이 담긴 PGN 파일에서 대국 간 전환도 할 수 있습니다.

분석 보드의 영역을 배치하려면 패널 탭({{label:Board.Tabs.Analysis}}, {{label:Board.Analysis.Report}}, {{label:Board.Tabs.Database}}, {{label:Board.Tabs.Annotate}}, {{label:Board.Tabs.Coach}} 또는 {{label:Board.Tabs.Info}})이나 엔진 카드의 여섯 점 손잡이를 드래그하거나 탭 막대, 기보 헤더, 패널 영역 헤더의 이동 손잡이 버튼을 사용해 미리보기 또는 키보드로 다른 영역의 옆, 위, 아래에 배치할 수 있습니다. 하나의 패널을 두 영역 위에 걸쳐 놓으려면(예: 기보와 탭 위에 {{label:Board.Tabs.Database}} 배치) 먼저 한 영역 위에 패널을 놓은 다음 다른 영역을 그 옆으로 옮기세요. 영역을 되돌리려면 {{label:Board.Area.ReturnToTabs}}(엔진 창은 {{label:Board.Area.ReturnToEngines}})를 누르거나 탭 목록 위로 드래그하세요.

레퍼토리, 게임, 상대 대비 탭은 각각 고유한 활성 레이아웃을 유지합니다. 세 가지 기본 프리셋({{label:Board.Layout.Preset.Repertoire}}, {{label:Board.Layout.Preset.GameReview}}, {{label:Board.Layout.Preset.Preparation}})이 포함되어 있으며, {{label:Board.Action.More}}({{label:Board.Layout.SaveAs}} 및 {{label:Board.Layout.Manage}}) 또는 {{label:Menu.View}}({{label:Board.Layout.SaveAs}} 및 {{label:Board.Layout.LayoutsMenu}})에서 직접 레이아웃을 저장하고 전환하거나 저장된 레이아웃의 이름을 바꾸고 삭제할 수 있습니다. [[setting:board-layout]]({{label:Settings.BoardLayout.Reset}})을 사용하면 저장된 레이아웃은 유지한 채 세 가지 탭 종류의 기본 레이아웃을 복원합니다.

영역의 크기를 바꾸려면 영역 사이의 선을 드래그하세요. 선 양쪽의 영역만 바뀌며, 제목 표시줄만 남은 영역은 밀어내는 힘을 다음 영역으로 넘깁니다.

탭을 숨기려면(예: 사용하는 모든 패널을 별도 영역으로 표시할 때) 탭 표시줄 끝 핸들 아래의 {{label:Board.Area.HideTabs}}을(를) 클릭하세요. 이웃한 영역이 그 자리를 차지합니다. 탭은 위치와 크기를 유지하며, 탭이 숨겨진 동안 기보 머리글에 나타나는 {{label:Board.Arrange.ShowTabs}} 버튼, 탭 단축키 또는 보고서 생성으로 다시 표시할 수 있습니다. 탭이 숨겨진 동안 되돌린 패널은 숨겨진 탭으로 들어갑니다. 탭이 숨겨진 동안에는 {{label:Board.Action.More}}와 {{label:Menu.View}}에서도 {{label:Board.Arrange.ShowTabs}}을(를) 찾을 수 있습니다.

두 번째 화면을 쓰려면 분석 보드의 일부를 두 번째 창으로 옮긴 뒤 그 창을 다른 화면으로 드래그하세요. 탭 줄 끝의 손잡이 메뉴에서 {{label:Board.SecondWindow.Move}} 아래의 패널을 선택합니다. 별도 영역으로 표시된 패널, 기보, 별도 창으로 표시된 엔진에는 헤더에 {{label:Board.SecondWindow.Move}} 버튼이 있습니다(엔진 창은 너비가 충분할 때만 표시됩니다). {{label:Board.Tabs.Analysis}} 탭 안의 엔진 카드에서는 손잡이 메뉴에 해당 항목이 있습니다. 보드, 탭 줄, {{label:Board.Tabs.Practice}}은(는) 기본 창에 남습니다. 옮긴 부분은 모두 하나의 두 번째 창을 공유하며, 두 부분 사이의 경계선을 드래그해 크기를 조절할 수 있습니다. 이 부분들은 항상 기본 창에 표시된 보드에 속합니다. {{label:Board.SecondWindow.Return}}은(는) 한 부분을 제자리로 되돌리고, 두 번째 창을 닫으면 모두 되돌아옵니다. Studio를 종료할 때 두 번째 창이 열려 있으면 다음 시작 시 같은 부분들로 다시 열립니다. 그때 해당 화면이 연결되어 있지 않으면 그 실행 동안에는 기본 창에 머뭅니다.
