---
id: puzzles
title: 퍼즐과 전술 훈련
summary: ChessRiddle 온라인 훈련 또는 오프라인 퍼즐 데이터베이스로 전술 문제 풀기.
source: 2d4ef8ea80d2d71b
---

퍼즐을 풀려면 [[page:new-tab]]을 열고 {{label:Home.Card.Puzzle.Title}}을(를) 클릭하세요.

ChessRiddle 훈련을 사용할 수 있을 때는 퍼즐 패널 상단의 소스 선택기에서 {{label:Puzzle.Source.ChessRiddle}}와 {{label:Puzzle.Source.Offline}} 사이를 전환하거나, {{label:Puzzle.Source.UseOffline}}을(를) 클릭해 바로 오프라인 퍼즐로 이동할 수 있습니다. 선택기에는 {{label:Puzzle.Source.Lessons}}도 있으며, ChessRiddle 훈련을 사용할 수 없을 때도 표시됩니다.

**{{label:Puzzle.Source.ChessRiddle}}**를 사용하려면 연결된 ChessRiddle 계정이 필요합니다(퍼즐 패널에서 직접 연결하거나 [[page:accounts]]에서 연결 가능):
- 모드 메뉴에서 {{label:Training.Tactics}}, {{label:Training.Positional}}, {{label:Training.Mixed}} 또는 {{label:Training.Mistakes}}를 선택하세요. 포지셔널 퍼즐은 정확히 한 수로 풉니다.
- {{label:Training.Mixed}}에서는 먼저 퍼즐이 전술적인지 포지셔널인지 결정하세요. 틀린 추측은 시도를 오답으로 만듭니다. 설정의 {{label:Training.Settings.PositionalPercentage}}은(는) 혼합 퍼즐 중 포지셔널 퍼즐의 비율을 정합니다.
- 세 가지 모드는 머릿속으로 보드를 보는 연습입니다. 필요한 정보는 훈련 열 아래 패널에 있으며, 제출하면 그 자리에 엔진이 나타납니다.
  - {{label:Training.PreMoves}}: 패널에 방금 둔 수가 나오지만 보드는 그 이전 포지션을 보여 줍니다. 그 수들이 이르는 포지션을 푸세요.
  - {{label:Training.Pieceless}}: 보드는 비어 있고 패널에 기물이 나열됩니다. {{label:Training.ShowPieces}}를 켜면 기물이 보입니다.
  - {{label:Training.OpeningBlunder}}: {{label:Training.OpeningMoves}} 목록의 한 수가 상대의 실수입니다. 그 수를 선택한 다음 응징하는 수를 입력하세요. {{label:Training.ShowOpeningMoves}}를 켜면 보드가 목록을 따라갑니다. 목록 위의 {{label:Training.Opening.All}}에서 한 가지 오프닝이나 변형만 골라 훈련할 수 있습니다.
  - 패널 머리글의 {{label:Training.Voice.TurnOn}}를 누르면 음성이 수나 기물을 읽어 줍니다. `Space` 키로 재생하고 일시 정지합니다. 수를 입력하기 전까지 화살표 키로 목록을 이동합니다. 음성은 영어로 나옵니다.
  - 기물이나 수를 표시하거나 힌트를 요청하면 그 시도는 레이팅에 반영되지 않습니다.
- {{label:Training.Evaluation.Mode}}에서는 수를 두지 않습니다. 보드 옆의 막대나 패널의 숫자로 엔진 평가를 -5에서 +5까지 추정하세요. 플러스는 백에게 유리합니다. 추정값은 실제 값의 40%까지, 최소 0.7폰까지 벗어나도 됩니다. {{label:Training.Settings.ShowMoves}} 설정은 여기서 레이팅에 영향을 주지 않습니다.
- {{label:Training.Conversion.Mode}}에서는 내가 분명히 우세하고, {{label:Training.Resistance.Mode}}에서는 불리합니다. 가장 강한 수를 찾으세요. 둘 다 정확히 한 수만 두며, 최선의 수보다 최대 1폰까지 나빠도 됩니다. 둘 다 포지션 레이팅에 반영됩니다.
- 포지션 문제와 {{label:Training.Evaluation.Mode}}, {{label:Training.Conversion.Mode}}, {{label:Training.Resistance.Mode}} 문제를 푼 뒤에는 chessriddle.com에 글이 있으면 {{label:Training.Explanation.Title}}에서 해답이 왜 맞는지 글로 알려 줍니다. 옆의 수를 클릭하면 보드에 표시됩니다. 전술 퍼즐 뒤에는 첫 수가 틀렸거나 수를 입력하지 않고 {{label:Training.ShowSolution}}를 선택했을 때만 설명이 나타납니다.
- 보드에서 양쪽의 수를 입력한 뒤 해답을 제출합니다.
- AI 연결이 있으면 {{label:Training.CoachFeedback}}(으)로 코치가 현재 진행 중인 퍼즐들을 살펴봅니다. 코치는 제출한 모든 변화수와 퍼즐이 틀린 이유를 봅니다. 퍼즐을 풀 때마다 코치에게 짧은 메모를 남길 수 있습니다. 틀린 퍼즐 뒤에는 {{label:Training.Note.Title}}, 맞힌 퍼즐 뒤에는 {{label:Training.Note.Add}}을(를) 클릭하거나 `N` 키를 누르세요. 설정에서 {{label:Training.Settings.AskNote}}을(를) 켜면 틀린 퍼즐 뒤에 다음으로 넘어갈 때 메모가 저절로 열립니다. {{label:TrainingRun.Skip}}를 누르면 메모 없이 넘어갑니다. 메모를 저장해도 코치는 시작되지 않습니다. 요청하면 코치가 이런 메모를 쓰거나 바꾸거나 지울 수도 있습니다. 원할 때 한 주나 다른 기간의 훈련을 검토해 달라고 코치에게 요청하세요. 코치는 이전 기간과 나란히 놓인 결과, 모든 메모, 풀지 못한 퍼즐을 받습니다. ChessRiddle 계정이 연결되어 있으면 chessriddle.com, 앱 또는 다른 컴퓨터의 Studio에서 푼 퍼즐도 포함됩니다. 레이팅 대결도 포함되고, 끝난 아레나는 따로 표시되며, Riddle Streak와 레이팅 없는 대결은 포함되지 않습니다. 코치가 내 퍼즐을 언급하면 번호를 클릭해 분석 보드에서 여세요.
- {{label:Training.Settings.Title}}을(를) 클릭해 {{label:Training.Settings.Difficulty}}, {{label:Training.Settings.Motif}}, {{label:Training.Settings.ShowSolutionLength}}, {{label:Training.Settings.ShowTimer}}, {{label:Training.Settings.TimerMode}}을(를) 선택하세요.
- 훈련 단축키를 보려면 {{label:Training.Shortcuts.Title}}을(를) 클릭하거나 `?` 키를 누르세요.

**{{label:Puzzle.Source.Offline}}**는 [[setting:puzzles-directory]]에 저장된 로컬 퍼즐 데이터베이스를 사용합니다:
- 데이터베이스 드롭다운을 열고 {{label:Common.AddNew}}을(를) 선택해 카탈로그에서 퍼즐 데이터베이스를 다운로드하거나, {{label:Puzzle.ChooseLocalFolder}}을(를) 클릭해 로컬 폴더를 선택하세요.
- {{label:SideBar.Settings}}(톱니바퀴 아이콘)를 클릭해 {{label:Puzzle.RatingRange}} 설정, {{label:Puzzle.Theme}}별 필터링 및 {{label:Puzzle.Progressive}}, {{label:Puzzle.HideRating}}, {{label:Puzzle.JumpToNextPuzzleImmediately}}, {{label:Puzzle.TrackPuzzleTime}} 옵션을 켜거나 끌 수 있습니다.
- {{label:Training.ReplyLabel}}({{label:Training.Reply.Instant}}, {{label:Training.Reply.Normal}}, {{label:Training.Reply.Slow}})은 내가 수를 둔 뒤 Studio가 상대의 응수를 두기까지 기다리는 시간을 정합니다. 엔드게임 탭과 같은 설정입니다.
- 선택한 퍼즐 데이터베이스를 제거하려면 {{label:Puzzle.DeleteDatabase}}을(를) 사용하세요.
- AI 연결이 있으면 개인 코치가 각 퍼즐의 첫 결과를 읽을 수 있습니다: 둔 수, 힌트 또는 표시된 해답, 그리고 시간.

**{{label:Puzzle.Source.Lessons}}**는 노트북에서 포지션이 있는 레슨을 플래시카드처럼 훈련합니다:
- 보드에는 포지션과 둘 차례만 보이며, 레슨 제목은 공개할 때까지 숨겨집니다.
- 포지션을 충분히 생각한 다음 한 수를 두세요. 그러면 {{label:LessonTraining.Reveal}}을 클릭할 때까지 보드가 잠깁니다. 수순이 없는 레슨은 바로 {{label:LessonTraining.Reveal}}로 넘어갑니다.
- 공개하면 제목, 메모, 저장된 수순과 변화로 표시된 내 수, 그리고 내 수가 레슨의 수였는지가 보입니다. 보드는 다시 자유로워지고 엔진이 시작됩니다.
- {{label:Board.Practice.Again}}, {{label:Board.Practice.Hard}}, {{label:Board.Practice.Good}}, {{label:Board.Practice.Easy}}로 스스로 평가하거나 1~4를 누르세요. 아는 레슨은 덜 자주 돌아오고, {{label:Board.Practice.Again}}으로 평가한 레슨은 같은 세션에서 나중에 다시 나옵니다.
- 위쪽에서 {{label:LessonTraining.AllGroups}} 또는 레슨 그룹 하나를 고르세요.
