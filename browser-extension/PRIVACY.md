# Privacy policy: Analyze in ChessRiddle Studio

Analyze in ChessRiddle Studio reads the current URL and game-interface elements on
Chess.com and Lichess to add a link for the displayed game. All detection runs
locally in your browser.

The extension does not collect or store personal information, record browsing
history, use analytics, or send network requests. It has no extension servers.

When you choose **Analyze in ChessRiddle Studio**, your browser passes the game's
canonical public URL to your installed ChessRiddle Studio desktop application
through the `chessriddle-studio:` protocol. Query parameters, fragments, and
Lichess player secrets are removed. ChessRiddle Studio then retrieves the game
directly from the chess service.

If you played the finished game on an account that is connected in ChessRiddle
Studio, and you have downloaded that account's games before, ChessRiddle Studio
opens the stored copy. If the game is missing there, ChessRiddle Studio adds it
first. For a Chess.com game, it does this by downloading the account's new games
from Chess.com. These games are stored on your computer.

The extension runs only on `https://chess.com`, `https://www.chess.com`, and
`https://lichess.org`. You can revoke site access or uninstall it through your
browser's extension settings.

Questions and reports: https://github.com/felixabeck/chessriddle-studio/issues
