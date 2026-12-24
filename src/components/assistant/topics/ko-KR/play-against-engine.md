---
id: play-against-engine
title: 엔진과 대국하기
summary: 로컬 엔진 또는 다른 사람과의 대국 설정, 시간 제어 및 오프닝 북 지정, 임의의 포지션에서 대국 시작하기.
source: 99ededc7612811bf
---

대국을 시작하려면 [[page:new-tab]]을 열고 {{label:Home.Card.PlayChess.Button}}을(를) 클릭하세요. 분석 보드 상단 표시줄의 {{label:Board.Action.PlayFromHere}}을(를) 클릭하거나 기보의 수를 마우스 오른쪽 버튼으로 클릭해 원하는 포지션에서 바로 대국할 수도 있습니다.

대국을 시작하기 전에:
- 각 진영에 대해 {{label:Board.Opponent.Human}}(이름 입력) 또는 {{label:Common.Engine}}([[page:engines]]에서 설치된 엔진을 선택하고 해당 대국용 UCI 옵션 조정)을 선택하세요.
- 백과 흑을 바꾸려면 {{label:Board.Action.ChangeColors}}을(를) 클릭하세요.
- {{label:Board.Opponent.TimeSettings}}에서 사람 쪽은 {{label:GoMode.Time}}({{label:GoMode.Time}} 및 {{label:Board.Opponent.Increment}} 포함) 또는 {{label:Board.Opponent.Unlimited}}을(를) 선택합니다. 엔진 쪽은 {{label:Board.Opponent.PerMove}}을(를) 선택하면 매 수마다 정해진 시간 동안 생각하고(바꾸지 않으면 3초, 또는 시간 대신 깊이나 노드 수), {{label:Board.Opponent.Clock}}을(를) 선택하면 사람처럼 시계를 사용해 둡니다. 양쪽이 모두 시계로 둘 때 {{label:Board.Opponent.SameTimeControl}}는 두 시간을 같게 유지합니다. 한쪽 시간을 바꾸면 다른 쪽도 함께 바뀝니다. 엔진이 {{label:Board.Opponent.PerMove}}로 둘 때는 그 엔진이 자기 시간을 유지하므로 이 옵션이 보이지 않습니다.
- 엔진 쪽에서는 {{label:Board.Opponent.Strength}}에서 {{label:Board.Opponent.FullStrength}} 또는 {{label:Board.Opponent.LimitedStrength}}을 고릅니다. {{label:Board.Opponent.LimitedStrength}}을 고르면 슬라이더로 엔진이 둘 레이팅을 정합니다(예: 약 1500 Elo). Stockfish처럼 강도 제한을 지원하는 엔진에서만 나타납니다. 엔진의 CPU 스레드와 해시 크기는 {{label:Board.Opponent.AdvancedSettings}}에 있습니다. Maia에는 최대 강도가 없습니다. 슬라이더는 Maia가 흉내 내는 사람의 Lichess 레이팅을 정합니다.
- 필요에 따라 {{label:Board.Opponent.EnableOpeningBook}}을(를) 선택하고 {{label:Board.Opponent.OpeningBookFile}}을(를) 고른 뒤 {{label:Board.Opponent.OpeningBookMaxPlies}}을(를) 설정하세요. PGN 또는 EPD 북은 대국의 시작을 무작위로 정합니다. 직접 설정한 포지션이나 수순에서 시작하면 사용되지 않습니다.
- 사용자 지정 포지션에서 시작하려면 대국 시작 전에 보드 상단 표시줄의 {{label:Board.Action.More}} 메뉴에서 {{label:Board.Action.EditPosition}}을(를) 사용하거나 `E`를 누르세요.
- {{label:Board.Opponent.StartGame}}을(를) 클릭해 대국을 시작합니다.

대국 중:
- 사람이 엔진을 상대로 둘 때는 미리 두기(프리무브)를 사용할 수 있습니다.
- 마지막 수를 무르려면 보드 상단 표시줄의 {{label:Board.Action.TakeBack}}을(를) 사용하세요.
- 대국을 끝내려면 {{label:Board.Opponent.Resign}}(또는 엔진 대 엔진 대국에서는 {{label:Board.Opponent.Abort}})을(를) 클릭하세요.
- 언제든지 {{label:Board.Analysis.Analyze}}을(를) 클릭해 탭을 분석 모드로 전환하거나, {{label:Board.Analysis.Logs}}을(를) 클릭해 엔진 로그를 확인할 수 있습니다.
- 대국이 끝나면 {{label:Home.NewGame}}을(를) 클릭해 새 대국을 설정하세요.

대국을 PGN으로 복사하려면 {{label:Board.Action.More}} 메뉴에서 {{label:Board.Action.CopyPgn}}을(를) 선택하세요(`Ctrl/Cmd+K`). 대국 전이나 후에 {{label:Board.Action.PasteGame}}(보드에 포커스가 있을 때 `Ctrl/Cmd+V`)을(를) 사용하면 클립보드의 PGN 또는 FEN이 새 분석 탭에서 열립니다. 대국이 진행 중일 때는 사용할 수 없습니다.
