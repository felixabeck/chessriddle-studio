---
id: endgames
title: 엔드게임 훈련
summary: Studio를 상대로 이론 엔드게임을 두고, Studio가 모든 수를 엔드게임 테이블로 확인합니다.
source: 5dccc0c9b8c936f4
---

엔드게임을 훈련하려면 [[page:new-tab]]을 열고 {{label:Home.Card.Endgames.Title}}을(를) 클릭하세요. Studio에는 한 가지를 제외한 모든 엔드게임의 테이블이 들어 있어 이 탭은 오프라인에서도 작동합니다. {{label:Endgames.Family.RookPawnRook}} 테이블은 한 번만 다운로드하면 됩니다.

오른쪽 패널에서 연습할 내용을 고르세요:
- {{label:Endgames.FamilyLabel}}: {{label:Endgames.Family.KingPawnKing}}, {{label:Endgames.Family.QueenPawn}}, {{label:Endgames.Family.RookPawn}}, {{label:Endgames.Family.BishopKnightMate}}, {{label:Endgames.Family.QueenRook}} 또는 {{label:Endgames.Family.RookPawnRook}}.
- {{label:Endgames.RoleLabel}}: {{label:Endgames.Attacker}}(으)로는 이긴 포지션을 받아 승리해야 합니다. {{label:Endgames.Defender}}(으)로는 폰이나 기물이 하나 적은 무승부 포지션을 받아 무승부를 지켜야 합니다. {{label:Endgames.Family.BishopKnightMate}}와 {{label:Endgames.Family.QueenRook}}에는 수비자 역할이 없습니다.
- {{label:Endgames.LevelLabel}}: {{label:Endgames.Level.Easy}}, {{label:Endgames.Level.Medium}}, {{label:Endgames.Level.Hard}} 또는 {{label:Endgames.Level.Any}}. 어려운 포지션일수록 단 한 수만 결과를 지키는 순간이 더 많고, 결과를 놓치는 수도 더 많습니다. 폰이 그냥 승격까지 달려가는 포지션은 가장 쉬운 난이도에만 나옵니다.
- {{label:Endgames.ColourLabel}}: {{label:Endgames.White}}, {{label:Endgames.Black}} 또는 {{label:Endgames.Random}}. 이것은 어느 편을 둘지만 정합니다.
- {{label:Training.ReplyLabel}}: {{label:Training.Reply.Instant}}, {{label:Training.Reply.Normal}}, {{label:Training.Reply.Slow}}. 내가 수를 둔 뒤 Studio가 응수하기까지 기다리는 시간을 정합니다.

첫 수를 두기 전이나 포지션이 끝난 뒤에 선택을 바꾸면 맞는 포지션이 바로 시작됩니다. 이미 그 포지션에서 수를 두었다면 Studio가 먼저 묻습니다. {{label:Endgames.NewPosition}}은 맞는 포지션을 시작하고, {{label:Endgames.KeepPlaying}}는 보드의 포지션을 그대로 둡니다. 새 선택은 그다음 포지션부터 적용됩니다.

{{label:Endgames.Family.RookPawnRook}}를 처음 선택하면 {{label:Endgames.NewPosition}} 대신 해당 엔드게임 테이블(33 MB) 카드가 표시됩니다. {{label:Common.Install}}을 클릭하세요. 다운로드가 끝나면 첫 포지션이 시작되고, 이후 세션은 오프라인에서도 작동합니다. {{label:Endgames.TechniqueLabel}}에서 공격자는 {{label:Endgames.Technique.Lucena}}, 수비자는 {{label:Endgames.Technique.Philidor}}, {{label:Endgames.Technique.Vancura}}, {{label:Endgames.Technique.ShortSide}} 중에서 고릅니다.

{{label:Endgames.NewPosition}}을(를) 클릭하고 보드에서 수를 두세요. Studio는 가장 끈질긴 수비나 가장 까다로운 공격으로 응수합니다. 공격자일 때 Studio는 계속 승리를 노립니다. 할 수 있는 한 교환과 반복을 피합니다.

어떤 수가 결과를 놓치면 게임이 즉시 멈추고 Studio가 이유를 알려 줍니다. 그런 다음 선택하세요:
- {{label:Endgames.TakeBack}}: 그 수를 지우고 다른 수를 시도합니다.
- {{label:Endgames.ShowMove}}: 그 수를 지우고 올바른 수를 화살표로 봅니다. 그러면 이 포지션은 해결 못 함으로 집계됩니다.
- {{label:Endgames.NewPosition}}: 이 포지션을 떠납니다.

결과가 확실해지면 포지션이 해결됩니다. 공격자는 체크메이트했을 때나 기물 구성이 바뀌어도 승리가 유지될 때, 수비자는 규칙에 따른 무승부가 되었을 때, 기물 구성이 바뀌어도 무승부가 유지될 때, Studio가 더 이상 당신을 시험할 방법이 없을 때, 또는 당신이 40수 동안 지켜 냈을 때입니다. 다음 포지션은 {{label:Endgames.NextPosition}}을(를), 수를 분석 보드에서 열려면 {{label:Endgames.Analyse}}을(를) 클릭하세요.

상단의 숫자는 이번 세션의 결과를 보여 줍니다: {{label:Endgames.Results.FirstTry}}, {{label:Endgames.Results.WithTakeBacks}}, {{label:Endgames.Results.NotSolved}}.

AI 연결이 있으면 개인 코치가 각 포지션이 어떻게 진행됐는지 읽을 수 있습니다: 둔 수, 무르기, 표시된 수.
