import { expect, test } from "vitest";
import { onlinePlatformOfSite } from "./onlineSite";

test.each([
    ["https://lichess.org/AbCdEfGh", "lichess"],
    ["https://en.lichess.org/AbCdEfGh", "lichess"],
    ["lichess.org INT", "lichess"],
    ["Chess.com", "chesscom"],
    [" Chess.com INT blitz ", "chesscom"],
    ["https://www.chess.com/game/live/123", "chesscom"],
    ["https://www.chess.com", "chesscom"],
    ["https://chess.com", "chesscom"],
    ["www.chess.com", "chesscom"],
    ["notchess.com", null],
    ["Bad Wiessee", null],
    ["?", null],
    ["", null],
    [null, null],
    [undefined, null],
    ["Berlin chess.com club", null],
] as const)("onlinePlatformOfSite(%j) is %j", (site, platform) => {
    expect(onlinePlatformOfSite(site)).toBe(platform);
});
