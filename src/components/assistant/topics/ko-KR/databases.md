---
id: databases
title: 데이터베이스, 탐색기, 포지션 검색, 선수 및 토너먼트
summary: 기보 데이터베이스 추가 또는 다운로드, 참조 데이터베이스 지정, 탐색기에서 포지션 검색, 대국·선수·토너먼트 탐색하기.
source: 0b690de056f7a7ee
---

데이터베이스는 PGN 파일과 함께 [[page:library]] ({{label:SideBar.Library}})에 표시되며 [[setting:databases-directory]]에 저장됩니다.

데이터베이스를 추가하려면 [[page:library]]를 열고 {{label:Library.AddDatabase}}을(를) 클릭하세요:
- {{label:Databases.Add.Web}}: 카탈로그에서 엄선된 기보 데이터베이스를 다운로드합니다.
- {{label:Common.Local}}: 로컬 PGN 파일(`.pgn.zst` 또는 `.pgn.bz2` 포함), ChessBase 데이터베이스 또는 압축 파일(`.cbh`, `.2cbh`, `.cbv`, `.cbz`), SCID 데이터베이스(`.si4`, `.si5`) 중 하나를 선택하고 {{label:Common.Name}}과 선택 사항인 {{label:Common.Description}}을 입력한 뒤 {{label:Databases.Add.Convert}}을(를) 클릭합니다. ChessBase 데이터베이스나 압축 파일, 또는 SCID 데이터베이스의 `.si4`나 `.si5` 파일을 창에 끌어다 놓을 수도 있습니다. 그러면 파일이 입력된 상태로 이 대화 상자가 열립니다. 데이터베이스의 모든 파일을 한 폴더에 두세요. PGN 파일을 데이터베이스 위에 놓으면 그 데이터베이스에 추가되고, 다른 곳에 놓으면 보드 탭으로 열립니다.

[[page:library]]에서 데이터베이스를 선택해 관리하세요:
- 탐색기, 레퍼토리 빌더, 게임 보고서의 새로운 수(노벨티), Coach에서 기본 참조 데이터베이스로 사용하려면 {{label:Databases.Settings.ReferenceDatabase}}을(를) 선택하세요.
- 더 빠른 조회를 위해 검색 인덱스를 만들거나 제거하려면 {{label:Databases.Settings.Indexed}}을(를) 선택하세요.
- 데이터베이스 표 보기를 열려면 {{label:Databases.OpenDatabase}}을(를) 클릭하세요.
- {{label:Databases.Settings.AddGames}}로 PGN 파일을 추가하거나 {{label:Board.Action.More}} (⋯) -> {{label:Databases.Settings.ExportPGN}}로 PGN으로 내보낼 수 있습니다.
- {{label:Board.Action.More}} (⋯)에서 {{label:Files.Move}}로 데이터베이스를 다른 폴더로 옮기거나 {{label:Common.Delete}}로 삭제할 수 있습니다. 같은 두 작업은 각 데이터베이스 행 끝의 아이콘으로도 있습니다.
- {{label:Board.Action.More}} (⋯)을(를) 클릭하면 중복된 선수 항목을 병합하는 {{label:Databases.Settings.MergePlayers}}, 대국을 정리하는 {{label:Databases.Settings.RemoveDup}} 및 {{label:Databases.Settings.RemoveEmpty}}, 그리고 Linux와 macOS에서는 대국을 라이브러리의 PGN 파일에 두고 데이터베이스를 그 파일의 검색 색인으로 만드는 {{label:Collections.Migrate}}이(가) 표시됩니다.

데이터베이스 표 보기에서는 {{label:Common.Games}}, {{label:Databases.Card.Players}}, {{label:Databases.Settings.Events}} 사이를 전환할 수 있습니다:
- 대국을 검색 및 정렬하고, 미리 보거나(미리보기는 눈 버튼으로 수를 숨길 수 있습니다, [[setting:hide-preview-moves]]) 분석 보드에서 엽니다. {{label:Common.MoreOptions}}를 누르면 {{label:Databases.Game.Event}} 등 다른 필터가 나옵니다(반복 개최되는 대회는 회차마다 연도와 함께 표시됩니다). 필터가 접혀 있을 때 버튼의 점은 그중 하나가 설정되어 있음을 뜻합니다. {{label:Databases.Game.SearchByPosition}}는 보드를 열고, 그 보드의 {{label:Board.Tabs.Database}} 패널은 거기서 배치하거나 둔 포지션에 대한 이 데이터베이스의 게임을 보여 줍니다.
- {{label:Databases.Patterns.Menu}}(검색 옆의 도형 버튼)는 폰 구조, 엔드게임, 대국 이벤트 또는 캐슬링으로 대국을 찾습니다. 예를 들면 고립된 퀸 폰, 다른 색 비숍 엔드게임, 스모더드 메이트입니다. 여러 필터를 고르면 다른 검색 항목과 함께 모두 일치해야 합니다. {{label:Databases.Patterns.Custom}}은 편집기를 열어 폰을 놓고, 칸에 폰이 없어야 함을 지정하고, 양쪽의 기물을 고르고, 이 모든 것이 몇 수 동안 유지되어야 하는지 정할 수 있게 합니다. 이미 가지고 있던 데이터베이스에서 처음으로 기본 제공 필터를 쓰면 대국을 백그라운드에서 한 번 준비하며, 나중에 추가한 대국은 바로 준비됩니다. {{label:Common.MoreOptions}}에서 {{label:Databases.Patterns.EcoFrom}}과 {{label:Databases.Patterns.EcoTo}}은 목록을 ECO 코드 범위로 제한합니다. {{label:Databases.Game.CommentContains}} 필드는 한 주석에 입력한 텍스트가 들어 있는 대국을, {{label:Databases.Game.Annotator}} 필드는 해당 주석자의 대국을 찾습니다. 버전 1.11 이하에서 가져온 대국에는 주석자가 저장되어 있지 않으므로, 주석자로 찾으려면 다시 가져오세요.
- 여러 게임 선택: Ctrl/Cmd-클릭으로 게임을 추가하거나 빼고, Shift-클릭으로 그 사이의 행을 선택하며, Ctrl/Cmd+A로 검색 결과 전체를 선택하고, Escape로 선택을 해제합니다. 목록 위의 막대에서 {{label:Databases.Selection.Export}}와 {{label:Databases.Selection.Copy}}를 사용할 수 있고, 오른쪽에 열리는 패널의 데이터베이스로 선택을 끌어다 놓을 수도 있습니다. 게임은 목록에 보이는 순서대로 기록됩니다.
- ⋯ 메뉴({{label:Databases.Menu.Label}})의 {{label:Databases.Renumber.Action}}는 데이터베이스의 모든 게임에 {{label:Common.Games}}의 현재 정렬 순서대로 1부터 N까지 번호를 매깁니다. 검색 필터는 적용되지 않습니다. 연결된 컬렉션은 PGN 파일이 그 순서로 다시 기록되며, 버전 기록이 켜져 있으면 이전 상태가 먼저 버전으로 저장됩니다.
- {{label:Databases.Card.Players}}에서 선수를 선택하면 {{label:Home.Personal.Overview}}, {{label:Home.Personal.Ratings}}, {{label:Home.Personal.Openings}}(대화형 오프닝 트리)와 {{label:Databases.FIDE.Info}}를 통한 FIDE 정보를 볼 수 있습니다. {{label:Home.Personal.Openings}} 탭에서 {{label:Databases.OpeningTree.Prepare}}을(를) 사용하면 선택한 수순, 색상, {{label:Databases.OpeningTree.Since}} 기간을 그대로 이어서 엽니다.
- 선수의 공식 FIDE 레이팅을 보려면 {{label:Databases.FIDE.Info}}를 열고 {{label:Databases.FIDE.ThisIsThePlayer}}로 맞는 선수를 선택하세요. Studio는 선택을 기억하고, 현재 FIDE 레이팅을 선수 이름 아래에, 레이팅 기록을 {{label:Databases.FIDE.Info}}에 표시합니다. {{label:Databases.FIDE.Change}}와 {{label:Databases.FIDE.Unlink}}로 선택을 바로잡을 수 있습니다. 선수의 대국에 FIDE ID가 하나만 있으면 Studio가 선택 없이 그 선수의 레이팅을 표시합니다. {{label:Home.Personal.Ratings}}에서는 {{label:Databases.FIDE.Standard}}, {{label:Databases.FIDE.Rapid}}, {{label:Databases.FIDE.Blitz}}를 구분하고 온라인 대국은 결과만 표시합니다.
- 연결된 선수의 경우 {{label:Board.Tabs.Info}}와 {{label:Databases.Game.EditData}}의 대국 정보가 그 선수의 Elo 칸 아래에 대국한 달의 FIDE 레이팅을 보여 주며, {{label:Databases.FIDE.UseRating}}로 넣을 수 있습니다. 시간 제한에 따라 스탠더드, 래피드, 블리츠가 정해지고, 시간 제한이 없으면 토너먼트 이름에 따라 정해집니다. 선수 카드에서 {{label:Databases.FIDE.FillMissing}}를 누르면 대국 수를 확인한 뒤 그 선수의 레이팅 없는 모든 대국에 각 대국한 달의 FIDE 레이팅을 넣습니다.
- {{label:Databases.Settings.Events}}에서는 이름으로 토너먼트를 검색하고 날짜, 참가자 수, 대국 수 또는 평균 Elo로 정렬할 수 있습니다. 토너먼트를 선택하면 그 대국이 표시됩니다. 대국을 두 번 클릭하거나 Enter를 누르면 열리고, 연필({{label:Databases.Game.EditData}})을 클릭하거나 F2를 누르면 대국 정보를 편집할 수 있습니다. {{label:Databases.Tournament.CrossTable}} 탭에서는 누가 누구와 두어 어떤 결과가 나왔는지 볼 수 있으며, 결과를 클릭하면 대국이 열립니다. 대회에서 {{label:Databases.Tournament.ShowInGameList}}를 누르면 그 대회로 필터링된 {{label:Common.Games}}이 열립니다.

선수 카드의 {{label:Home.Personal.Preparation}} 탭에서 상대의 대국을 내 레퍼토리 파일과 비교하세요:
- 상대의 색, {{label:Databases.OpeningTree.Since}} 기간을 고르고(온라인 계정이 연결된 경우) {{label:Databases.OpeningTree.OverTheBoard}}, {{label:Databases.OpeningTree.Online}} 또는 {{label:Databases.Preparation.Both}} 중 하나를 선택합니다. {{label:Databases.Preparation.Refresh}}을(를) 클릭하면 비교를 다시 실행하고, {{label:Databases.OpeningTree.Prepare}}을(를) 클릭하면 해당 탭의 색상과 {{label:Databases.OpeningTree.Since}} 기간을 사용해 분석 보드에서 시작 포지션을 엽니다.
- 상대가 드물게만 둔 라인과 빈틈을 숨기려면 {{label:Databases.Preparation.MinGames}} 값을 높이세요. 파일에서 해당 라인이 접히고 훈련에서도 제외됩니다.
- 상대가 두는 수순과 {{label:Databases.Preparation.GapsTitle}}을(를) 확인하세요. 행을 클릭하면 다른 곁가지 변화가 숨겨진 채 해당 포지션에서 레퍼토리 파일이 열리며, 기보 상단에서 {{label:Notation.PreparationOpponentLines}}와(과) {{label:Notation.PreparationAllLines}} 사이를 전환할 수 있습니다.
- 상대의 대국이 내 파일을 벗어났다가 몇 수 안에 돌아오면, 라인은 상대의 수순과 함께 “{{label:Databases.Preparation.Transposes}}”(으)로 표시되고, 그 대국은 더 이상 빈틈으로 세지 않습니다.
- 라인은 상대의 첫 수에 따라 묶이며 가능성이 높은 것이 먼저 나옵니다. {{label:Databases.Preparation.ColumnChance}}은(는) 내 레퍼토리대로 둘 때 그 포지션이 나올 가능성을 나타내며, 최근 대국일수록 더 많이 반영됩니다. 기간 {{label:Databases.Preparation.PeriodAuto}}은(는) 최근 3년을 사용합니다. 대국이 20개 미만이면 5년, 그래도 부족하면 모든 대국을 사용합니다.
- 훈련하지 않을 첫 수나 라인은 선택을 해제하세요. 상대가 몇 년 전에 그만둔 첫 수는 처음부터 선택이 해제되어 있습니다. 레퍼토리에 응수가 여러 개 있으면 {{label:Databases.Preparation.YourMove}}에서 내 응수를 고르세요.
- 시간과 {{label:Databases.Preparation.Scope}}에서 훈련할 범위를 정하고 시작하세요. 상대의 대국이 도달한 포지션에서 내 수를 묻고, 가능성이 높은 것부터 묻습니다. 남는 시간은 참조 데이터베이스에서 가장 흔한 응수에 씁니다. 답은 평소의 간격 반복 일정에 반영됩니다.
- Lichess 또는 Chess.com 계정만 있는 상대를 대비하려면 [[page:library]]에서 {{label:Library.OnlineOpponent}}을(를) 클릭해 계정을 조회하고 기간과 타임 컨트롤을 선택해 대국을 다운로드한 뒤 {{label:Home.Personal.Preparation}} 탭에서 바로 선수 카드를 여세요(같은 계정을 다시 입력하면 다시 다운로드하지 않고 바로 열립니다).

분석 보드에서 오프닝 탐색기를 사용하려면 {{label:Board.Tabs.Database}} 탭을 여세요:
- 소스 드롭다운과 {{label:Board.Database.CompareWith}}에서 {{label:Board.Database.LichessAll}} 또는 {{label:Board.Database.LichessMaster}}를 선택하세요(Lichess 온라인 탐색기를 사용하려면 [[page:accounts]]에서 Lichess 계정에 로그인해야 합니다).
- ChessBase 오프닝 북을 사용하려면 소스 메뉴나 {{label:Board.Database.CompareWith}}에서 {{label:Board.Database.AddBook}}를 선택하고 `.ctg` 파일을 고르세요. `.cto`와 `.ctb` 파일은 옆에 그대로 두세요. 탐색기는 북의 수를 게임 수, 점수, 평균 레이팅, 저자가 단 표시와 함께 보여 줍니다. 북에는 게임이 아니라 통계가 들어 있으므로 게임 목록은 없습니다. {{label:Board.Database.RemoveBook}}를 누르면 목록에서 빠집니다.
- 위쪽에는 {{label:Board.Database.Stats}}(수 통계), 아래쪽에는 {{label:Board.Database.Games}}(일치하는 대국)이 표시되며 두 영역이 모두 표시된 동안 가운데 구분선을 끌어 높이를 나눌 수 있습니다. {{label:Board.Database.HideGames}} 또는 {{label:Board.Database.ShowGames}}로 대국 목록을 숨기거나 표시하고 설정 톱니바퀴로 소스 제어 영역을 펼치거나 접을 수 있으며, 두 버튼은 패널이 별도 타일일 때는 패널 헤더에, 탭 안에 있을 때는 소스 행 끝에 배치됩니다. {{label:Board.Area.Notation}} 열에는 보드 국면에서 이어지는 수가 표시되며 다음 수는 굵게 강조됩니다.
- 로컬 데이터베이스의 수 통계에서 수 앞의 작은 선은 최근 몇 년 동안 이 국면 대국 중 그 수의 비율이 어떻게 바뀌었는지 보여 주고, ± 열은 둘 차례인 쪽 기준으로 그 수의 득점을 선수 레이팅으로 예상한 점수와 비교합니다(값 위에 포인터를 올리면 평균 레이팅별 수치가 보입니다). 여러 소스를 비교할 때는 설정 톱니바퀴를 열고 {{label:Board.Database.StatsTable.ShowPar}}을 클릭하면 소스마다 ± 열이 표시됩니다.
- {{label:Board.Database.CompareWith}}을(를) 클릭해 두 소스를 나란히 보거나, {{label:Board.Database.Local.Position}}을 열어 {{label:Board.Database.Local.Exact}}와 {{label:Board.Database.Local.Partial}} 포지션 검색(폰 구조 검색용 {{label:Board.Database.Local.SimilarStructure}} 및 사용자 지정 패턴용 {{label:Fen.Empty}} 포함)을 전환할 수 있습니다.
- 여러 플레이어를 한 번에 보려면 {{label:Board.Database.CompareWith}}에서 {{label:Board.Database.Players.FindMenu}}을 선택하고, 데이터베이스를 고른 뒤 이름을 입력하고 {{label:Board.Database.Players.WhiteShort}} 또는 {{label:Board.Database.Players.BlackShort}}를 클릭하세요. 각 플레이어는 두 번째 열에 탭을 하나씩 가지며, {{label:Board.Database.Players.Add}}로 최대 여덟 명까지 추가할 수 있습니다. 탭 아래 버튼은 선택한 플레이어의 색과 결과를 한 번의 클릭으로 바꾸고, {{label:Board.Database.Games}}는 그 플레이어의 대국을 보여 줍니다.
- 분석 보드에서 {{label:Board.Tabs.Database}} 패널을 별도 영역으로 표시할 수도 있으며, {{label:Board.Area.ReturnToTabs}}로 다시 탭으로 되돌릴 수 있습니다.
- {{label:Databases.OpeningTree.Prepare}}로 데이터베이스 선수의 보드를 열면 탐색기가 참조 데이터베이스를 상대 대국 옆의 추가 열로 먼저 표시합니다. {{label:Board.Database.RemoveReference}}을(를) 클릭해 열을 숨기거나 {{label:Board.Database.AddColumn}}을(를) 클릭해 다른 열을 추가할 수 있습니다.
