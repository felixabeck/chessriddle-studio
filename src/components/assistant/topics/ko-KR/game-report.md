---
id: game-report
title: 게임 복기 및 보고서
summary: 로컬 엔진으로 기보를 분석하여 정확도, 평가 및 시간 그래프, 오프닝과 레퍼토리 메모, 보드 위 주요 장면을 확인합니다.
source: d2ec57a4ccd58850
---

게임 보고서는 로컬 체스 엔진으로 메인라인의 모든 수를 분석하고 그 결과를 단계별 게임 복기로 정리해 줍니다.

보고서를 생성하려면 분석 보드에서 기보를 열고 {{label:Board.Analysis.Report}} 탭으로 이동한 뒤 {{label:Board.Analysis.GenerateReport}}를 클릭하거나 {{label:Settings.Keybinds.Actions.GENERATE_REPORT}} 단축키를 누르세요.

{{label:Board.Analysis.GenerateReport}} 대화상자에서:
- 로컬 {{label:Common.Engine}}을 선택합니다. 설치된 엔진이 없다면 [[page:engines]]에서 추가할 수 있습니다.
- 수당 탐색 제한(깊이, 시간 또는 노드 수)을 설정합니다.
- {{label:Board.Analysis.MarkMoves}}에서 주 변화의 어떤 수에 수 품질 기호(`!!`, `!`, `!?`, `?!`, `?`, `??`)를 붙일지 선택합니다. {{label:Settings.ReviewMarks.Unmarked}} 선택은 내가 붙인 표시를 그대로 두고, {{label:Settings.ReviewMarks.Unannotated}} 선택은 내가 주석을 달지 않은 게임에만 표시를 붙입니다(내가 쓴 설명이나 기호가 하나라도 있으면 주석이 달린 게임으로 봅니다). {{label:Settings.ReviewMarks.All}} 선택은 내 표시도 바꾸며, {{label:Settings.ReviewMarks.None}} 선택은 표시를 쓰지 않습니다. 복기가 쓴 표시를 바꾸거나 지우면 내 결정이 우선합니다. 나중의 복기는 {{label:Settings.ReviewMarks.All}}로 실행할 때만 지운 표시를 다시 쓰며, 표시를 지운 게임은 주석이 있는 게임으로 취급됩니다. 복기의 표시와 그에 대한 내 변경은 게임을 저장하고 다시 열기 전까지만 내 표시와 구분되며, 그 이후에는 복기가 게임에 있는 모든 표시를 내 표시처럼 다루고 지운 표시는 잊히며, Studio는 그 표시를 내 표시가 아니라 게임의 표시로 보여 줍니다. 평가는 어떤 경우에도 저장되며, {{label:Board.Analysis.Report}} 패널은 게임에 무엇이 기록되었는지와 관계없이 엔진이 찾은 결과를 보여 줍니다. 같은 선택이 [[setting:review-marks]]에도 있으며 저장된 분석을 표시할 때도 적용됩니다.
- 기보에 더 나은 수 변화도를 추가하려면 {{label:Board.Analysis.ShowVariations}}를 켭니다.
- 참고 데이터베이스에서 처음 벗어나는 수에 `N`을 표시하려면 {{label:Board.Analysis.AnnotateNovelties}}를 켭니다. 이 옵션은 [[page:library]]에서 준비된 참고 데이터베이스가 선택되어 있어야 합니다.
- 시작하려면 {{label:Board.Analysis.Analyze}}를 클릭합니다.

보고서가 실행되는 동안 진행 버튼에서 취소할 수 있습니다. 메인라인을 편집해도 진행 중인 보고서가 취소됩니다.

완료되면 {{label:Board.Analysis.Report}}에 다음이 표시됩니다:
- 사용한 엔진, 탐색 제한, 날짜가 적힌 간결한 헤더와 그 옆의 작은 {{label:Board.Analysis.Report.Regenerate}} 버튼. {{label:Board.Analysis.GenerateReport}} 버튼은 현재 보고서가 없을 때만 표시됩니다.
- 균형 잡힌 포지션에서 시작한 게임이라면 스코어보드 위에 한 문장 요약이 표시됩니다. 불균형한 시작 포지션에서는 요약 문장이 표시되지 않습니다.
- 플레이어 이름과 레이팅, 대표 수치인 {{label:Board.Analysis.Accuracy}}, {{label:Board.Analysis.Report.AverageLoss}}, 게임 단계별 정확도, 그리고 0이 흐리게 표시되는 여섯 가지 수 품질 행을 담은 하나의 스코어보드. 0이 아닌 숫자를 클릭하면 해당 수로 이동하며, 각 항목 라벨에 마우스를 올리거나 키보드로 포커스하면 의미를 설명해 줍니다.
- 0 기준선이 있는 {{label:Board.Analysis.Report.Evaluation}} 그래프(마우스 오버 또는 키보드 포커스 시 설명 제공). 그래프에서 수 위에 마우스를 올리면 그 수의 평가와 양측의 승리 확률을 볼 수 있으며, 엔진이 제공하면 무승부 확률도 표시됩니다. 절반 이상의 수에 시계 시간이 기록되어 있으면 그래프 아래에 {{label:Board.Analysis.Report.TimeUsage}} 막대가 나타나며, 막대를 클릭하면 해당 수로 이동합니다.
- 오프닝 이름, 새 수(`N`)가 있을 때의 표시, 그리고 내 진영에 대한 레퍼토리 메모를 담은 오프닝 및 레퍼토리 영역. 진영은 [[page:accounts]]에 연결된 Lichess, Chess.com 또는 별칭 계정과 플레이어 이름을 대조해 결정하며, 일치하는 이름이 없으면 보드 아래쪽 진영을 기준으로 합니다(보드를 뒤집으면 해당 진영도 바뀝니다). 레퍼토리를 벗어난 위치(클릭 시 화살표와 함께 해당 포지션에 포커스)나 어디까지 따라갔는지를 보여 줍니다. 레퍼토리 파일을 완전히 읽지 못한 경우에는 흐린 안내 한 줄만 표시됩니다: {{label:Board.Analysis.Report.RepertoireIncomplete}}
- {{label:Board.Analysis.Report.KeyMoments}}: 엔진이 찾은 결과와 내가 표시한 수를 함께 나열합니다(내가 직접 붙인 유일수 기호 `□`도 포함되지만, 설명만 있는 수는 포함되지 않습니다). 흥미로운 수 표시 `!?`는 엔진의 것이든 내 것이든 주요 장면이 되지 않습니다. 복기의 표시를 바꾸거나 지운 수에서는 내 표시만 셉니다. 지운 표시는 그 수를 빼고, 바꾼 표시는 새 표시가 주요 장면이 될 때만 남깁니다. 부정확한 수(`?!`)로만 주요 장면이 되는 수를 빼려면 {{label:Board.Analysis.Report.ShowInaccuracies}}을 끄세요. 기보, 개수, 차트에는 그대로 남으며 선택은 기억됩니다. 내가 표시를 붙인 게임에서 내 표시와 엔진의 표시가 다르면 {{label:Board.Analysis.Report.JudgementYou}} 및 {{label:Board.Analysis.Report.JudgementEngine}} 라벨과 함께 둘 다 보여 줍니다. 가져온 게임이나 저장 후 다시 연 게임처럼 내가 그 표시를 붙였는지 Studio가 모를 때는 대신 {{label:Board.Analysis.Report.JudgementGame}} 라벨을 씁니다. 내 진영은 플레이어 이름으로만 찾습니다(일치하는 이름이 없을 때 보드 아래쪽 진영을 쓰는 레퍼토리 메모와는 다릅니다). 상대의 수는 엔진이 실수나 블런더(`?` 또는 `??`)로 판정한 경우 또는 내가 직접 `?`, `??`, `!`, `!!`, `□`를 붙인 경우에만 나타나며, {{label:Board.Analysis.Report.Tag.Opponent}} 태그와 함께 내가 응징했는지 놓쳤는지를 표시합니다. 복기가 현재 게임과 일치하는 동안 여섯 가지 수 품질 개수, 개수 클릭 이동, 차트는 복기 자체의 표시를 따릅니다(차트는 각 주요 장면을 표시합니다). 행을 클릭하면 해당 수를 두기 직전 포지션으로 이동해 보드 위의 두 화살표(실제로 둔 수와 더 나은 수)가 모두 그 칸에서 시작합니다. {{label:Board.Analysis.Report.PreviousMoment}}와 {{label:Board.Analysis.Report.NextMoment}}로 차례대로 넘기거나 {{label:Board.Analysis.Report.FilterBoth}}, {{label:Board.Analysis.Report.FilterWhite}}, {{label:Board.Analysis.Report.FilterBlack}}으로 필터링할 수 있습니다. 각 장면에는 {{label:Board.Analysis.Report.Tag.TurningPoint}}이나 {{label:Board.Analysis.Report.Tag.TimeTrouble}} 같은 태그와 엔진 수순으로 확인되는 실수 유형도 함께 표시됩니다.
- {{label:Board.Analysis.Report.Regenerate}} 옆의 {{label:MistakePractice.Title}}은(는) 내 실수와 블런더(`?`, `??`)를 하나씩 차례로 보여 줍니다. 보드에는 실수 직전의 포지션과 실제로 둔 수가 표시되고, 기보와 엔진은 숨겨집니다. 더 좋은 수를 두세요. 엔진의 첫 번째 선택뿐 아니라 보고서가 부정확한 수 이하로 표시하지 않을 모든 수가 인정됩니다. 틀린 수를 둔 뒤에는 다시 시도하거나 {{label:Training.ShowSolution}}을(를) 클릭할 수 있습니다. Studio가 어느 쪽이 나인지 모르면 먼저 색을 선택하세요. 끝나면 상대편 실수도 연습할 수 있습니다. 아무것도 저장되지 않으며 게임은 그대로 유지됩니다. {{label:MistakePractice.BackToGame}}을(를) 누르면 연습이 끝납니다. 표시를 바꾸거나 지운 수는 나오지 않습니다.
- 내 `?!`, `?`, `??` 장면과 상대의 `?`, `??` 장면에서만 {{label:Board.Analysis.Report.Explain}}을 클릭해 해당 포지션에 포커스하고 그 장면에 대한 질문과 함께 {{label:Board.Tabs.Coach}}를 열 수 있습니다. AI 연결이 설정되어 있지 않으면 이 버튼은 숨겨집니다.
- AI 연결이 있고 리뷰가 최신인 동안 {{label:Board.Analysis.Report.Regenerate}} 옆에 {{label:Board.Analysis.Report.Debrief}}가 나타납니다. 복기는 대국을 함께 살펴봅니다. 코치는 당신의 주석을 엔진을 쓰기 전의 당신 생각으로 읽고, 자신의 주장을 엔진으로 확인하고, 가장 중요했던 두세 개에서 네 개의 순간을 고르고, 코치 페이지의 {{label:Coach.WriteAccess.Title}}에서 {{label:Coach.WriteAccess.GameNotes}}이 켜져 있으면 그 내용을 대국 노트에 씁니다. 직접 쓴 노트에는 내용을 보태고, 당신의 글은 동의한 경우에만 바꿉니다. 변경은 답변 아래에 표시되며 {{label:Coach.Notebook.Changes.Action.Undo}}로 되돌릴 수 있습니다. 대국 자체에는 아무것도 쓰이지 않습니다. 대화에 이미 메시지가 있으면 Studio가 먼저 새 대화를 시작할지, 이 대화에서 계속할지, 나중에 할지 묻습니다.

Studio는 각 대국의 최신 보고서를 이 컴퓨터에 보관합니다. 대국을 다시 열면 그 보고서 또는 Studio가 자신의 대국을 위해 백그라운드에서 만든 보고서가 저절로 열립니다. 표시만 될 뿐 대국에는 아무것도 기록되지 않으며 자신의 기호는 그대로 남습니다. 더 나은 수순에는 작은 엔진 아이콘이 붙으며, [[setting:review-lines]]에서 끌 수 있습니다. 이런 수순에 수나 코멘트를 추가하면 내 변형 수순이 되어 게임과 함께 저장됩니다. 보고서 전체를 게임에 저장하려면 {{label:Board.Analysis.Report.SaveToGame}}을 클릭하세요. 기보의 보기 옵션에서 {{label:Notation.ShowEngineLines}} 및 {{label:Notation.ShowEngineMarks}} 항목은 보고서가 추가한 것을 숨기고, 내 수순과 표시는 그대로 둡니다. 레퍼토리 파일에서는 보고서가 저절로 열리지 않습니다.

나중에 기보를 수정했다면 {{label:Board.Analysis.GenerateReport}} 또는 {{label:Board.Analysis.Report.Regenerate}}로 보고서를 다시 생성해 복기 내용을 업데이트하세요.
