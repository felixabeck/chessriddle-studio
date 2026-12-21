---
id: endgames
title: Endgame training
summary: Play theoretical endgames against Studio, which checks every move with endgame tables.
---

To train endgames, open [[page:new-tab]] and click {{label:Home.Card.Endgames.Title}}. Studio carries the endgame tables for every endgame but one, so the tab works offline; the tables for {{label:Endgames.Family.RookPawnRook}} are a one-time download.

Choose what to practice in the panel on the right:
- {{label:Endgames.FamilyLabel}}: {{label:Endgames.Family.KingPawnKing}}, {{label:Endgames.Family.QueenPawn}}, {{label:Endgames.Family.RookPawn}}, {{label:Endgames.Family.BishopKnightMate}}, {{label:Endgames.Family.QueenRook}}, or {{label:Endgames.Family.RookPawnRook}}.
- {{label:Endgames.RoleLabel}}: as {{label:Endgames.Attacker}} you get a won position and must win it; as {{label:Endgames.Defender}} you get a drawn position a pawn or a piece down and must hold the draw. {{label:Endgames.Family.BishopKnightMate}} and {{label:Endgames.Family.QueenRook}} have no defender role.
- {{label:Endgames.LevelLabel}}: {{label:Endgames.Level.Easy}}, {{label:Endgames.Level.Medium}}, {{label:Endgames.Level.Hard}}, or {{label:Endgames.Level.Any}}. Harder positions have more moments where only one move keeps the result, and more moves that throw it away. A pawn that simply runs to promotion comes only at the easiest level.
- {{label:Endgames.ColourLabel}}: {{label:Endgames.White}}, {{label:Endgames.Black}}, or {{label:Endgames.Random}}. This only decides which side you play.
- {{label:Training.ReplyLabel}}: {{label:Training.Reply.Instant}}, {{label:Training.Reply.Normal}}, or {{label:Training.Reply.Slow}}. This sets how long Studio waits after your move before it plays its reply.

If you change a choice before your first move, or after a position is over, a matching position starts at once. If you have already moved in the position, Studio asks first: {{label:Endgames.NewPosition}} starts a matching one, and {{label:Endgames.KeepPlaying}} keeps the position on the board. Your new choices then apply to the next position.

The first time you choose {{label:Endgames.Family.RookPawnRook}}, a card for its endgame tables (33 MB) takes the place of {{label:Endgames.NewPosition}}. Click {{label:Common.Install}}: when the download is done, the first position starts, and later sessions work offline. Its {{label:Endgames.TechniqueLabel}} choices are {{label:Endgames.Technique.Lucena}} for the attacker and {{label:Endgames.Technique.Philidor}}, {{label:Endgames.Technique.Vancura}} and {{label:Endgames.Technique.ShortSide}} for the defender.

Click {{label:Endgames.NewPosition}} and play your move on the board. Studio answers with the toughest defence or the most testing attack. As the attacker, Studio keeps trying to win: it avoids trades and repetitions while it can.

If a move throws the result away, play stops at once and Studio says why. Then choose:
- {{label:Endgames.TakeBack}}: remove the move and try another one.
- {{label:Endgames.ShowMove}}: remove the move and see a correct move as an arrow. The position then counts as not solved.
- {{label:Endgames.NewPosition}}: leave this position.

A position is solved when the result is safe: for the attacker at checkmate or when the material changes and the win stays; for the defender at a draw by rule, when the material changes and the draw stays, when Studio has no way left to test you, or after you have held it for 40 moves. Click {{label:Endgames.NextPosition}} for the next one, or {{label:Endgames.Analyse}} to open the moves on an analysis board.

The counts at the top show this session's results: {{label:Endgames.Results.FirstTry}}, {{label:Endgames.Results.WithTakeBacks}}, and {{label:Endgames.Results.NotSolved}}.

With an AI connection, your personal Coach can read how each position went: the moves you played, take-backs and a shown move.
