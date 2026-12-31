---
id: coach
title: 코치: 내 대국과 인사이트
summary: 로컬 엔진으로 내 대국을 백그라운드에서 자동 분석하고, 여러 대국의 추세를 확인하며, 저장된 분석을 다시 계산하지 않고 바로 불러옵니다.
source: 3f71943342a1c917
---

헤더에 고정된 링크에서 [[page:coach]] ({{label:SideBar.Coach}})을(를) 열어 내 게임을 검토하고 게임 전반의 패턴을 살펴보세요. 검토는 내 체스 엔진으로 로컬에서 실행되며, 내 게임과 검토 결과는 이 컴퓨터에 남습니다. AI 연결을 사용할 때만 AI 제공업체로 내용이 전송됩니다. 전송되는 내용은 “Coach 및 AI 연결” 주제에 정리되어 있습니다.

창이 작으면 {{label:Coach.Section.MyGames}}에 세 개의 탭이 표시됩니다: {{label:Coach.Insights.Title}}, {{label:Coach.Games.Title}}, {{label:Coach.Games.SetupTab}}. 창이 넓으면 모든 내용이 나란히 표시됩니다.

{{label:Coach.YourGames.Title}}에서 Studio는 [[page:accounts]]에 연결된 Lichess, Chess.com 또는 별칭 계정을 {{label:Coach.YourGames.AddName}}로 추가한 플레이어 이름과 함께 사용합니다. 계정 컬렉션과 계정 데이터베이스는 자동으로 포함되며, 라이브러리의 다른 컬렉션이나 데이터베이스는 대국 소스로 켜거나 끌 수 있습니다. 두 플레이어 중 정확히 한 명만 내 이름과 일치할 때 내 대국으로 간주되며, 일치하지 않는 대국이 있으면 이름을 추가하라는 안내가 표시됩니다.

{{label:Coach.Status.Title}}에서는 백그라운드 분석이 기본으로 켜져 있으며 Studio가 열려 있는 동안 한 번에 한 대국씩 분석합니다.
- 아직 설치된 엔진이 없다면 [[page:engines]] ({{label:SideBar.Engines}})에서 로컬 체스 엔진을 선택하세요.
- 수동 대국 리포트를 실행하는 동안에는 백그라운드 분석이 자동으로 일시 중지됩니다. 언제든 {{label:Coach.Status.Pause}} 및 {{label:Coach.Status.Resume}} 버튼으로 직접 제어할 수도 있습니다.
- 자동 분석은 여기 또는 [[settings-category:analysis]]의 [[setting:background-review-enabled]] ({{label:Settings.BackgroundReview.Enabled}})에서 끌 수 있습니다.
- 기본적으로 Studio는 최근 12개월 이내의 대국을 최신순으로 분석합니다. 더 오래된 대국도 포함하려면 [[setting:background-review-include-older]] ({{label:Settings.BackgroundReview.IncludeOlder}})를 켜세요.
- [[setting:background-review-strength]]에서 엔진이 각 포지션을 계산하는 시간을 정합니다. {{label:Settings.BackgroundReview.Strength.Quick}} 또는 보고서에서 마지막으로 선택한 한도를 쓰는 {{label:Settings.BackgroundReview.Strength.Own}} 중에서 고릅니다. 이후에 복기하는 게임에 적용되며, 더 강한 복기는 더 오래 걸립니다.

코치는 평가된 포지션의 공개 데이터베이스인 ChessDB로 레퍼토리를 확인할 수 있습니다. 코치에게 요청하고, 어떤 레퍼토리를 확인할지와 얼마만큼의 손실부터 수가 중요한지 말해 주세요. 그러면 Studio가 내가 둘 차례인 모든 포지션을 초당 약 하나씩 백그라운드에서 ChessDB에 묻습니다. 처음에는 무엇을 보내는지 보여 주며, 동의하기 전에는 아무것도 보내지 않습니다. 코치 패널과 이 페이지의 줄에 확인이 얼마나 진행되었는지 표시되고 {{label:Coach.Status.Pause}}와 {{label:Common.Stop}}가 있습니다. 그다음 코치에게 무엇을 찾았는지 물어보세요. 코치는 포지션 링크와 함께 수를 알려 주고, 심각한 경우는 엔진이 보게 할 수 있습니다. 일부러 두는 수를 알려 주면 그 수는 평가가 뚜렷이 나빠질 때만 다시 나옵니다.

코치는 모든 페이지에서 어떤 포지션이든 엔진이 살펴보게 할 수 있습니다. 큰 작업을 스스로 처리할 수도 있습니다. 예를 들어 레퍼토리 전체의 주석을 번역하거나, 설명을 추가하거나, 많은 대국에 변화를 추가합니다. 채팅에서 요청하고 어떤 챕터나 대국인지 말해 주세요. 그러면 코치가 작업을 시작합니다. Studio가 열려 있는 동안 백그라운드에서 챕터나 대국을 하나씩 차례로 처리하므로, 계속하라고 요청할 필요가 없습니다. 작업은 그 챕터와 대국만, 요청한 방식으로만 바꾸며, 실제로 둔 수는 절대 바꾸지 않습니다. 코치 패널과 이 페이지의 줄에 얼마나 진행되었는지 표시되고 {{label:Coach.Status.Pause}}, {{label:Coach.Status.Resume}}, {{label:Common.Stop}}가 있습니다. 다시 시작한 뒤에도 작업은 이어집니다. 저장하지 않은 변경 사항이 있는 챕터나 대국은 저장할 때까지 기다리며, 직접 엔진을 사용할 때는 그것이 우선합니다. AI 요금제 한도에 도달하면 작업은 일시 정지되고 진행 위치를 기억합니다. 마지막에는 제외된 항목이 줄에 나열됩니다. 작업이 일시 정지되었거나 끝났다면 {{label:Coach.Notebook.Changes.Action.UndoAll}}로 작업이 바꾼 내용을 되돌릴 수 있습니다. 단, 그 뒤에 다시 변경된 챕터와 대국은 제외됩니다.

{{label:Coach.Insights.Title}}에서는 기간(최근 30국, 최근 100국 또는 최근 12개월), 시간 제한, 색으로 필터링해 다음을 확인할 수 있습니다.
- 전체 정확도와 국면 단계별(오프닝, 미들게임, 엔드게임) 정확도.
- 종류별 및 단계별 대국당 실수 수.
- 시계 기록이 있는 대국 비율, 시간 압박에 걸린 대국 비율, 시간 압박 중 발생한 실수 비율.
- 레퍼토리를 먼저 벗어난 대국 수와 가장 자주 벗어난 지점. 벗어난 지점을 클릭하면 레퍼토리에서 그 포지션을 보거나 그곳에서 벗어난 대국 중 하나를 열 수 있습니다. 보드는 벗어난 수 직전의 포지션을 보여 줍니다.

수치가 표시되려면 조건에 맞는 분석 완료 대국이 최소 5국 필요하며, 두 기간 모두 충분한 대국이 있을 때 직전 기간과의 변화량이 표시됩니다. 레이팅, 승률, 대국 결과는 인사이트에 표시되지 않습니다.

{{label:Coach.Games.Title}}에는 가장 최근에 분석된 대국 최대 50국이 표시됩니다. 행을 클릭하면 {{label:Board.Analysis.Report}} 탭이 열린 상태로 분석 보드에서 대국이 열립니다.

저장된 분석과 수순이 일치하는 대국을 열면 엔진을 다시 실행하지 않고도 분석이 저절로 열립니다. {{label:Board.Analysis.Report}}에 분석이 표시되고, 평가와 수 표시는 [[setting:review-marks]]에서 고른 대로 기보에 나타납니다. 표시만 될 뿐 대국에 저장되지 않으며 자신의 기호는 그대로 남습니다.
