---
id: repertoires
title: 오프닝 레퍼토리
summary: 레퍼토리 만들기, 파일 또는 하나의 트리로 관리하기, 수순 가져오기 및 추가하기, 국면에 이름 붙여 일부만 작업하기, 참조 데이터베이스를 기준으로 수순 구축하기, 간격 반복 학습으로 연습하기, 한 국면에서 여러 내 응수 유지하기, 미완성 변형 수순·전위 추적하기. 목록으로 한 포지션 아래의 변화와 내 수가 여러 개인 포지션을 볼 수 있습니다.
source: 154e534740fc4152
---

레퍼토리는 분석 보드에 {{label:Board.Tabs.Repertoire}} 탭과 {{label:Board.Tabs.Practice}} 탭을 추가하는 레퍼토리 유형의 PGN 파일입니다. 레퍼토리 보드는 {{label:Board.Tabs.Repertoire}} 탭에서 열립니다.

레퍼토리를 만들려면 [[page:new-tab]]을 열고 {{label:Home.Card.NewRepertoire.Title}}을(를) 클릭하거나([[page:library]]에서 레퍼토리 파일을 만들 수도 있음) {{label:Common.Name}}을 입력하고 {{label:Common.WHITE}} 또는 {{label:Common.BLACK}}을 선택한 뒤 선택적으로 {{label:Home.Card.NewRepertoire.FromPgn}}에서 PGN을 고르거나 붙여 넣고 {{label:Common.Create}}을(를) 클릭하세요. {{label:Import.SaveToCollection}}을 켜고 파일 유형을 {{label:Files.FileType.Repertoire}}로 설정해 {{label:Home.Card.ImportGame.Title}}에서 PGN을 가져올 수도 있습니다.

{{label:Board.Tabs.Repertoire}} 탭에서 레퍼토리를 만드세요:
- 열려 있는 레퍼토리에 PGN 파일이나 붙여 넣은 대국을 병합하려면 {{label:Board.Practice.Build.ImportPgn}}을(를) 클릭하세요(참조 데이터베이스 유무와 관계없이 동작합니다).
- 빌더가 수 빈도와 커버리지를 표시할 수 있도록 [[page:library]]에서 {{label:Databases.Settings.ReferenceDatabase}}을(를) 설정하세요.
- 비어 있는 레퍼토리에서는 내장된 {{label:Board.Practice.Build.Presets}} 중 하나로 시작하거나 보드에 직접 수를 입력할 수 있습니다.
- {{label:Board.Practice.Build.SetAsStart}}을(를) 사용해 레퍼토리의 시작 포지션을 지정하세요(또는 기보의 수를 마우스 오른쪽 버튼으로 클릭하고 {{label:Menu.MarkAsStart}} 선택). 그러면 연습은 그 포지션 아래의 수순만 다룹니다. 하나의 트리로 관리하는 레퍼토리는 시작 포지션을 묻지 않고 전체 레퍼토리를 담으며, 대신 {{label:Board.Practice.Build.TrainPart}}로 그 일부만 연습할 수 있습니다.
- 표는 현재 국면에서 레퍼토리에 있는 모든 수를 내 수와 상대 수 모두, 시작 위치 이전과 바깥의 수까지 나열합니다. 이름 붙인 국면이면 그 이름, 참조 데이터베이스의 비율·대국 수·결과, 그 아래 라인 수와 {{label:Board.Practice.Build.YourCoverage}}를 보여줍니다. 데이터베이스의 다른 수는 표 아래에서 한 번의 클릭으로 볼 수 있습니다. 레퍼토리의 수를 클릭하면 그 수를 따라가고, 다른 수를 클릭하면 추가합니다. {{label:Board.Practice.Build.NextGap}}와 {{label:Board.Practice.Build.BiggestGap}}로 표 머리글의 {{label:Board.Repertoire.Threshold}}(또는 [[setting:repertoire-depth]])에서 정한 대국 수 이상 둔, 대비되지 않은 상대 응수로 이동하세요.

{{label:Board.Tabs.Practice}} 탭에서 레퍼토리를 연습하세요:
- 간격 반복 학습으로 복습할 포지션과 새 포지션을 연습하려면 {{label:Board.Practice.StartPractice}}을(를), 레퍼토리의 모든 포지션을 연습하려면 {{label:Board.Practice.PracticeFullRepertoire}}을(를) 클릭하세요.
- 보드에서 준비한 수를 둡니다. 틀린 수 뒤에 막히면 {{label:Board.Practice.ShowMove}}을(를) 클릭하세요.
- {{label:Board.Practice.ShowAll}}로 모든 카드를 확인하거나, {{label:Board.Practice.ShowLogs}}로 기록을 보거나, {{label:Common.Reset}}으로 진행 상태를 초기화할 수 있습니다.
- 복습할 카드가 있는 레퍼토리는 [[page:new-tab]]의 {{label:Home.Library.Due}} 필터에도 표시됩니다.
- 간격 반복 채점 방식과 세션당 새 카드 제한은 [[settings-category:repertoire]]([[setting:practice-grading]], [[setting:practice-new-per-session]])에서 설정하세요.

분석 보드의 기보에서:
- 한 수만 이어진 곁가지 수순은 미완성 분기를 쉽게 찾을 수 있도록 {{label:Notation.OpenVariation}}으로 점선 테두리가 표시됩니다. 다음 미완성 수순으로 이동하려면 {{label:Settings.Keybinds.Actions.NEXT_OPEN_VARIATION}} 단축키를 누르세요.
- 같은 레퍼토리의 다른 분기에도 나타나는 포지션이면 수 옆에 {{label:Notation.Transposition}} 아이콘이 표시되며, 클릭하면 다른 분기로 이동합니다.

내 응수가 여러 개인 경우:
레퍼토리에는 한 국면에 내 응수가 여러 개 있는 경우가 많습니다. 예를 들어 상대가 한 가지에만 대비하지 못하도록 두 가지 응수를 준비해 둘 수 있습니다. 이는 정상입니다. 연습에서는 레퍼토리가 그 국면에 담고 있는 내 응수가 모두 정답으로 인정되며, 연습은 내가 둔 수에서 이어집니다. 처음 보는 국면에서는 첫 번째 응수를 가르칩니다. 두지 않는 수순으로 레퍼토리에 남겨 두려면 그 수를 실수(?, ?? 또는 ?!)로 표시하세요. 그러면 연습에서는 그 수를 오답으로 처리하고 묻지 않습니다.

트리 위의 목록:
- {{label:Board.Tabs.Repertoire}} 탭의 표 아래에 있는 {{label:Board.Repertoire.Lines.Open}}은 현재 포지션 아래의 모든 변화를 한 줄에 하나씩 보여 줍니다. 여기서부터 번호를 매긴 수, 그 변화에서 가장 깊은 이름, 수의 개수가 표시됩니다. 수순 전환 표시는 다른 수순으로 저장된 변화나 트리의 다른 곳에서 이어지는 변화를 나타냅니다. 변화를 두 번 클릭하거나 Enter 키를 누르면 새 분석 보드에서 열리며, 거기서 바꾼 내용은 레퍼토리를 바꾸지 않습니다.
- 변화를 클릭해 선택하고(범위는 Shift+클릭, 또는 {{label:Board.Repertoire.Lines.SelectAll}}) 한꺼번에 삭제합니다. 확인 창에 삭제될 변화와 수의 개수가 나오며, {{label:Settings.Keybinds.Actions.UNDO}} (`Ctrl/Cmd+Z`)로 되돌릴 수 있습니다. 트리에 두고 싶지 않은 모범 기보나 다른 변화도 이렇게 지웁니다.
- {{label:Board.Repertoire.Replies.Open}}은 레퍼토리에 내 수가 둘 이상 있는 포지션을 보여 줍니다. ?, ??, ?! 표시가 있는 수는 세지 않습니다. 포지션이나 그 수 중 하나를 클릭하면 그곳으로 이동하고, 목록은 열린 채로 남아 있어 기보에서 수를 바꾸거나 지운 뒤 계속할 수 있습니다. {{label:Board.Repertoire.Replies.Confirm}}은 이 목록에서 항목을 숨기기만 합니다. 파일과 연습은 그대로이며, 항목의 수가 바뀌면 다시 나타납니다. 이 목록은 직접 열 때만 나타나고 다른 곳에서는 아무것도 세지 않습니다.

하나의 트리로 된 레퍼토리:
- 레퍼토리는 두 가지 방식으로 관리할 수 있습니다. 챕터가 있는 여러 파일(챕터당 한 대국)로 두거나, 모든 수순·주석·표시를 담은 단일 파일 하나의 트리로 둘 수 있습니다. 보드에서는 두 방식이 똑같이 동작하며, 연습·커버리지·상대 대비·Coach 모두 동일하게 읽습니다.
- 파일들로 하나의 트리를 만들려면 [[page:library]]를 열고 파일이 있는 폴더를 선택한 뒤(라이브러리 자체에 있는 파일의 경우 아무것도 선택하지 않음) {{label:Repertoire.Combine.Action}}을(를) 클릭하세요. 파일에 체크 표시하고 새 레퍼토리의 이름과 색을 정한 다음 {{label:Repertoire.Combine.Submit}}을(를) 클릭하세요.
- 합치기는 새 파일을 만듭니다. 원본 파일은 변경·이동·삭제되지 않으며 두 형태가 나란히 공존합니다.
- 둘을 동기화해 주는 기능은 없습니다. 합친 레퍼토리에서 수정해도 파일에는 반영되지 않고, 파일에서 수정해도 합친 레퍼토리에는 반영되지 않습니다. 합친 레퍼토리는 다시 파일들로 나눌 수 없습니다.
- 트리는 기본 시작 국면에서 출발합니다. 다른 색의 챕터는 건너뛰며, 다른 국면에서 시작하는 챕터는 해당 국면이 나오는 위치에 붙거나 배치하지 못함으로 보고됩니다.
- 챕터 제목과 파일 이름은 국면 이름(아래 참조)이 됩니다. 챕터 제목은 그 챕터가 다른 챕터들과 갈라지는 수에 붙으며, 제목이 같은 모든 챕터에 대해 한 번만 붙습니다. 파일 이름은 그 파일의 챕터들이 공유하는 국면에 붙지만 1. e4처럼 다른 파일의 챕터도 지나가는 국면에는 붙지 않으며, 모든 파일 이름의 공통 앞부분(“백_”)은 빠집니다. 이름은 첫 제안이므로 원하는 대로 바꾸거나 삭제하세요.
- 챕터의 첫 수 앞에 있는 주석은 전체 트리의 시작이 아니라 그 챕터 이름으로 된 국면에 붙습니다.
- 연습 진행도는 이어집니다. 각 국면은 가장 최근에 복습한 사본의 일정을 유지합니다. 복습 기록은 복사되지 않습니다. 이전 파일도 함께 남아 있는 동안에는 사용자가 직접 이전 파일을 삭제할 때까지 연습과 대비에서 해당 국면이 두 번 집계됩니다.
- 두 파일이 같은 국면에서 서로 다른 내 응수를 두면 둘 다 남고, 연습은 둘 다 정답으로 받아들입니다.
- 마지막 보고서에는 챕터, 수순, 이름 붙인 국면의 수와 옮겨진 연습 진행, 그리고 건너뛰거나 배치하지 못한 챕터가 있으면 그 챕터가 나옵니다.
- 하나의 트리로 관리되는 레퍼토리는 두 번째 대국을 받지 않습니다. 보드에 {{label:Board.Action.AddGame}}이(가) 표시되지 않으며, 해당 파일로 {{label:Databases.NewGame}} 또는 {{label:Board.Database.Save}}를 실행하면 거부됩니다. [[page:library]]에서는 카드에 이름 붙인 국면 목록이 표시되며, 항목을 클릭하면 해당 위치에서 트리가 열립니다.

어느 분석 보드에서든 레퍼토리에 수순을 가져오려면 보드의 {{label:Board.Action.More}} 메뉴에서 {{label:Repertoire.AddLines.Action}}을(를) 선택하세요. 레퍼토리를 고르고, 챕터가 있는 레퍼토리라면 챕터도 고릅니다. 보드의 수, 주석, 표시가 합쳐집니다. 레퍼토리와 다른 내 응수는 기존 응수를 대신하지 않고 그 옆에 추가되며, 연습은 둘 다 받아들입니다. 해당 레퍼토리 대국의 열린 탭에 저장되지 않은 변경이나 충돌이 있는 동안, 보드의 시작 국면이 레퍼토리에 없는 경우, 또는 새로운 내용이 없는 경우에는 아무것도 기록되지 않습니다. 수순을 추가하는 동안 레퍼토리가 변경되면 아무것도 기록되지 않으며 다시 시도할 수 있습니다. 저장되지 않은 변경이 없는 열린 레퍼토리 탭은 새 수순을 자동으로 표시합니다.

이름 붙인 국면과 트리의 일부:
- 기보에서 수를 마우스 오른쪽 버튼으로 클릭하고 {{label:Notation.Name.NamePosition}}을(를) 선택해 그 수가 도달하는 국면에 예컨대 “Najdorf” 같은 이름을 붙이세요. {{label:Notation.Name.Rename}} 및 {{label:Notation.Name.Remove}}로 이름을 바꾸거나 지울 수 있습니다.
- {{label:Board.Tabs.Repertoire}} 탭은 {{label:Board.Practice.Build.NamedPositions}}을 트리 순서대로 라인 수와 복습할 카드와 함께 나열하고, 표에는 {{label:Board.Practice.Build.Lines}} 열이 있습니다. 이름 붙인 국면을 클릭하면 그곳으로 가서 그 부분만 보여주며, 메뉴의 {{label:Board.Practice.Build.TrainPart}}는 {{label:Board.Tabs.Practice}} 탭을 열고 그 부분만 연습합니다.
- 수를 마우스 오른쪽 버튼으로 클릭하고 {{label:Notation.Focus.ShowLinesFromHere}}를 선택하면 그 아래 부분만 표시됩니다. 거기까지 이어지는 수들은 주석과 함께 한 줄의 단순 수순으로 나타나고 그 아래 모든 내용이 뒤따릅니다. 기보 헤더의 {{label:Notation.Focus.ShowWhole}}을(를) 누르면 전체 트리가 다시 표시됩니다.
- 화면에 400수를 초과하는 수가 표시되면 이름 붙인 국면이 이름과 수순 수만 보이는 한 줄로 접힌 채 열립니다. 해당 줄을 클릭하면 펼쳐집니다.
- 기보 머리글의 {{label:Notation.CollapseAll}}를 누르면 이름 붙인 국면이 모두 다시 접히고 목록이 맨 위로 돌아가서, 오프닝의 짧은 목록이 보입니다. 다른 수로 이동할 때까지 보드는 그대로이며, 곁가지는 그대로 유지됩니다.
- 수 위에는 현재 수까지 가는 길에 있는 이름 붙인 국면의 이름이 바깥쪽부터 한 줄로 표시되고(예: "카로칸 › 전진"), 그 뒤에 오프닝의 책 이름이 옵니다. 이름을 클릭하면 그 국면으로 돌아가고 제목이 펼쳐집니다. 가는 길에 이름 붙인 국면이 없으면 책 이름만 표시됩니다.
- 현재 국면의 오프닝 트리는 {{label:Board.Tabs.Repertoire}} 탭의 표입니다. 수순 전환 표시가 있는 수는 다른 수순으로 같은 국면에 도달하는 곳에 저장되어 있으며, 클릭하면 그곳으로 갑니다. 표를 기보 옆에 두려면 탭을 탭 줄에서 별도 영역으로 꺼내세요.
- 한 부분만 보이는 동안 {{label:Board.Tabs.Practice}}는 그 부분의 카드만 세고 연습합니다.

큰 트리의 한계:
- 라이브러리 동기화는 합친 레퍼토리도 다른 파일과 마찬가지로 업로드합니다. 웹사이트는 대국당 최대 20,000수, 중첩 변형 40단계, 파일당 5 MB까지 허용하며 국면 이름과 접기 기능은 표시하지 않습니다.
- Coach는 질문한 국면 아래의 레퍼토리를 최대 약 8 KB까지만 읽습니다. 큰 트리의 초반 부근에서는 일부에 불과하며, Coach도 그 사실을 안내받습니다.
- 열려 있는 트리는 앱의 세션 저장소에도 보관됩니다. 100,000수에 가까운 트리는 이 저장소를 초과할 수 있으며, 이 경우 앱이 경고를 띄우지만 파일 자체는 그대로 저장됩니다.
