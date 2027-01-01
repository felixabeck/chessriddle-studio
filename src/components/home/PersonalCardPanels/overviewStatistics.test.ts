import type { TFunction } from "i18next";
import type { PlayerTimeControl } from "@/utils/timeControl";
import { describe, expect, test } from "vitest";
import type {
    ColorStatsData,
    DailyStatsData,
    LatestRatingData,
    OpeningStatsData,
    SiteStatsData,
} from "@/bindings";
import {
    aggregateOpenings,
    busiestRatingLine,
    compareLatestRating,
    deriveOverviewStatistics,
    extractMonthlyResults,
    filterPlayerStats,
    formatResultCounts,
    formatScorePercent,
    hasOverTheBoardGames,
    hasUnstatedTimeControl,
    matchingTimeControls,
    siteTimeControls,
    MIN_SCORED_GAMES,
    type OpeningStats,
    playerGameCount,
    sortOpenings,
    scoreFraction,
    statisticsSites,
    websiteOf,
} from "./overviewStatistics";
import { officialRatingScales, websiteRatingScales } from "./ratingScales";
import { EVERY_TIME_CONTROL } from "./timeControlOptions";
import { fideRatingSystem } from "@/components/home/ratingSystems/fide";

function color(
    partial: Partial<ColorStatsData> & Pick<ColorStatsData, "is_player_white">,
): ColorStatsData {
    return {
        time_control: "600+0",
        won: 0,
        drawn: 0,
        lost: 0,
        rated_won: 0,
        rated_drawn: 0,
        rated_lost: 0,
        opponent_elo_sum: 0,
        event_classes: [],
        online: false,
        ...partial,
    };
}

function daily(partial: Partial<DailyStatsData> & Pick<DailyStatsData, "date">): DailyStatsData {
    return {
        time_control: "600+0",
        won: 0,
        drawn: 0,
        lost: 0,
        event_classes: [],
        online: false,
        max_player_elo: null,
        ...partial,
    };
}

function latest(
    partial: Partial<LatestRatingData> & Pick<LatestRatingData, "date" | "player_elo" | "game_id">,
): LatestRatingData {
    return {
        time_control: "600+0",
        time: null,
        event_classes: [],
        online: false,
        ...partial,
    };
}

function opening(
    partial: Partial<OpeningStatsData> & Pick<OpeningStatsData, "opening" | "is_player_white">,
): OpeningStatsData {
    return {
        time_control: "600+0",
        won: 0,
        drawn: 0,
        lost: 0,
        ...partial,
    };
}

function site(partial: Partial<SiteStatsData> = {}): SiteStatsData {
    return {
        site: "Lichess",
        player: "Magnus",
        daily: [],
        openings: [],
        colors: [],
        latest: [],
        ...partial,
    };
}

const mixedResultSites: SiteStatsData[] = [
    site({
        colors: [
            color({ is_player_white: true, won: 2, drawn: 1, lost: 1 }),
            color({ is_player_white: false, won: 0, drawn: 1, lost: 1 }),
        ],
        daily: [daily({ date: "2026.01.01", won: 2, drawn: 2, lost: 2, max_player_elo: 1800 })],
        openings: [
            opening({
                is_player_white: true,
                opening: "Sicilian Defense",
                won: 2,
                drawn: 1,
                lost: 0,
            }),
            opening({
                is_player_white: true,
                opening: "French Defense",
                won: 0,
                drawn: 0,
                lost: 1,
            }),
            opening({
                is_player_white: false,
                opening: "Caro-Kann Defense",
                won: 0,
                drawn: 1,
                lost: 1,
            }),
        ],
    }),
];

describe("mixed-result fixture", () => {
    test("White 2W 1D 1L 62.5%, Black 0W 1D 1L 25%, total 2W 2D 2L 50%", () => {
        const stats = deriveOverviewStatistics(mixedResultSites, websiteRatingScales);
        expect(
            formatScorePercent(stats.white.won, stats.white.drawn, stats.white.lost, "en-US"),
        ).toBe("62.5%");
        expect(formatResultCounts(stats.white.won, stats.white.drawn, stats.white.lost)).toBe(
            "+2 =1 −1",
        );
        expect(stats.white.games).toBe(4);
        expect(stats.white).toEqual({
            games: 4,
            won: 2,
            drawn: 1,
            lost: 1,
            ratedGames: 0,
            averageOpponent: null,
            performance: null,
        });
        expect(
            formatScorePercent(stats.black.won, stats.black.drawn, stats.black.lost, "en-US"),
        ).toBe("25%");
        expect(formatResultCounts(stats.black.won, stats.black.drawn, stats.black.lost)).toBe(
            "+0 =1 −1",
        );
        expect(stats.black.games).toBe(2);
        expect(
            formatScorePercent(stats.total.won, stats.total.drawn, stats.total.lost, "en-US"),
        ).toBe("50%");
        expect(formatResultCounts(stats.total.won, stats.total.drawn, stats.total.lost)).toBe(
            "+2 =2 −2",
        );
        expect(stats.total.games).toBe(6);
    });
});

describe("zero and one-colour cases", () => {
    test("zero games yields empty colour rows and no ratings", () => {
        const stats = deriveOverviewStatistics([site()], websiteRatingScales);
        expect(stats.total.games).toBe(0);
        expect(stats.white.games).toBe(0);
        expect(stats.black.games).toBe(0);
        expect(stats.ratings).toEqual([]);
        expect(stats.total.averageOpponent).toBeNull();
        expect(stats.total.performance).toBeNull();
        expect(stats.months).toEqual([]);
        expect(stats.whiteOpenings).toEqual([]);
        expect(stats.blackOpenings).toEqual([]);
    });

    test("only White games leave Black at zero", () => {
        const stats = deriveOverviewStatistics(
            [
                site({
                    colors: [color({ is_player_white: true, won: 1, drawn: 0, lost: 0 })],
                }),
            ],
            websiteRatingScales,
        );
        expect(stats.white.games).toBe(1);
        expect(stats.black.games).toBe(0);
        expect(stats.total.games).toBe(1);
        expect(
            formatScorePercent(stats.white.won, stats.white.drawn, stats.white.lost, "en-US"),
        ).toBe("100%");
    });
});

describe("rated opponents and FIDE performance", () => {
    test("games without rated opponents produce no performance line", () => {
        const stats = deriveOverviewStatistics(
            [
                site({
                    colors: [
                        color({
                            is_player_white: true,
                            won: 2,
                            drawn: 0,
                            lost: 0,
                            rated_won: 0,
                            opponent_elo_sum: 0,
                        }),
                    ],
                }),
            ],
            websiteRatingScales,
        );
        expect(stats.total.ratedGames).toBe(0);
        expect(stats.total.averageOpponent).toBeNull();
        expect(stats.total.performance).toBeNull();
    });

    test("the score fraction is exact before any rounding", () => {
        expect(scoreFraction(2, 1, 1)).toBe(0.625);
    });
});

describe("latest rating chronology", () => {
    test("an unrated day never sets the peak", () => {
        const stats = deriveOverviewStatistics(
            [
                site({
                    daily: [
                        daily({ date: "2026.03.01", won: 1, max_player_elo: 1800 }),
                        daily({ date: "2026.03.02", lost: 1, max_player_elo: null }),
                    ],
                }),
            ],
            websiteRatingScales,
        );
        expect(stats.ratings[0].peak).toBe(1800);
        const unrated = deriveOverviewStatistics(
            [site({ daily: [daily({ date: "2026.03.02", lost: 1, max_player_elo: null })] })],
            websiteRatingScales,
        );
        expect(unrated.ratings).toEqual([]);
    });

    test("same-day decline keeps peak 1800 and latest 1750", () => {
        const stats = deriveOverviewStatistics(
            [
                site({
                    daily: [daily({ date: "2026.03.01", won: 1, lost: 1, max_player_elo: 1800 })],
                    latest: [
                        latest({
                            date: "2026.03.01",
                            time: "10:00:00",
                            game_id: 1,
                            player_elo: 1800,
                        }),
                        latest({
                            date: "2026.03.01",
                            time: "18:00:00",
                            game_id: 2,
                            player_elo: 1750,
                        }),
                    ],
                }),
            ],
            websiteRatingScales,
        );
        expect(stats.ratings[0].peak).toBe(1800);
        expect(stats.ratings[0].latest).toBe(1750);
    });

    test("missing time orders before a present time on the same date", () => {
        expect(
            compareLatestRating(
                latest({ date: "2026.03.01", time: null, game_id: 9, player_elo: 1800 }),
                latest({ date: "2026.03.01", time: "00:00:00", game_id: 1, player_elo: 1700 }),
            ),
        ).toBeLessThan(0);
    });

    test("game id breaks remaining ties", () => {
        expect(
            compareLatestRating(
                latest({ date: "2026.03.01", time: "12:00:00", game_id: 1, player_elo: 1800 }),
                latest({ date: "2026.03.01", time: "12:00:00", game_id: 2, player_elo: 1750 }),
            ),
        ).toBeLessThan(0);
        const stats = deriveOverviewStatistics(
            [
                site({
                    latest: [
                        latest({
                            date: "2026.03.01",
                            time: "12:00:00",
                            game_id: 1,
                            player_elo: 1800,
                        }),
                        latest({
                            date: "2026.03.01",
                            time: "12:00:00",
                            game_id: 2,
                            player_elo: 1750,
                        }),
                    ],
                }),
            ],
            websiteRatingScales,
        );
        expect(stats.ratings[0].latest).toBe(1750);
    });
});

describe("filtering", () => {
    test.each([
        {
            selected: "rapid" as const,
            timeControls: { "Chess.com": "1800+0", Lichess: "1800+0" },
        },
        {
            selected: "daily" as const,
            timeControls: { "Chess.com": "1/86400", Lichess: "-" },
        },
    ])(
        "All websites $selected classifies all four aggregates by their own site",
        ({ selected, timeControls }) => {
            const info = {
                fide_id: null,
                site_stats_data: (["Chess.com", "Lichess"] as const).map((website) =>
                    site({
                        site: website,
                        daily: [
                            daily({
                                date: "2026.01.01",
                                time_control: timeControls[website],
                                won: 2,
                                max_player_elo: 1800,
                            }),
                        ],
                        openings: [
                            opening({
                                opening: `${website} Opening`,
                                is_player_white: true,
                                time_control: timeControls[website],
                                won: 2,
                            }),
                        ],
                        colors: [
                            color({
                                is_player_white: true,
                                time_control: timeControls[website],
                                won: 2,
                            }),
                        ],
                        latest: [
                            latest({
                                date: "2026.01.01",
                                game_id: 1,
                                player_elo: 1800,
                                time_control: timeControls[website],
                            }),
                        ],
                    }),
                ),
            };
            const filtered = filterPlayerStats(info, {
                website: "All websites",
                account: "All accounts",
                timeControls: [selected],
            });
            for (const key of ["daily", "openings", "colors", "latest"] as const) {
                expect(filtered[0][key]).toEqual(info.site_stats_data[0][key]);
                expect(filtered[1][key]).toEqual([]);
            }
            const stats = deriveOverviewStatistics(filtered, websiteRatingScales);
            expect(stats.total.games).toBe(2);
            expect(stats.months).toEqual([
                { name: "2026-01", count: 2, won: 2, drawn: 0, lost: 0 },
            ]);
            expect(stats.whiteOpenings.map((row) => row.name)).toEqual(["Chess.com Opening"]);
            expect(stats.ratings[0].latest).toBe(1800);
        },
    );

    test("applies website, account and time control once to daily, openings, colors and latest", () => {
        const info = {
            fide_id: null,
            site_stats_data: [
                site({
                    site: "Lichess",
                    player: "Magnus",
                    daily: [
                        daily({
                            date: "2026.01.01",
                            time_control: "60+0",
                            won: 1,
                            max_player_elo: 1700,
                        }),
                        daily({
                            date: "2026.01.02",
                            time_control: "600+0",
                            won: 1,
                            max_player_elo: 1800,
                        }),
                    ],
                    colors: [
                        color({ time_control: "60+0", is_player_white: true, won: 1 }),
                        color({ time_control: "600+0", is_player_white: true, won: 1 }),
                    ],
                    openings: [
                        opening({
                            time_control: "60+0",
                            is_player_white: true,
                            opening: "Bullet Opening",
                            won: 1,
                        }),
                        opening({
                            time_control: "600+0",
                            is_player_white: true,
                            opening: "Rapid Opening",
                            won: 1,
                        }),
                    ],
                    latest: [
                        latest({
                            time_control: "60+0",
                            date: "2026.01.01",
                            game_id: 1,
                            player_elo: 1700,
                        }),
                        latest({
                            time_control: "600+0",
                            date: "2026.01.02",
                            game_id: 2,
                            player_elo: 1800,
                        }),
                    ],
                }),
                site({
                    site: "Chess.com",
                    player: "Other",
                    colors: [color({ is_player_white: false, won: 5 })],
                }),
            ],
        };
        const filtered = filterPlayerStats(info, {
            website: "Lichess",
            account: "Magnus",
            timeControls: ["rapid"],
        });
        expect(filtered).toHaveLength(1);
        expect(filtered[0].daily).toHaveLength(1);
        expect(filtered[0].colors).toHaveLength(1);
        expect(filtered[0].openings).toEqual([
            expect.objectContaining({ opening: "Rapid Opening" }),
        ]);
        expect(filtered[0].latest).toEqual([expect.objectContaining({ player_elo: 1800 })]);
        const stats = deriveOverviewStatistics(filtered, websiteRatingScales);
        expect(stats.white.won).toBe(1);
        expect(stats.ratings[0].latest).toBe(1800);
        expect(stats.whiteOpenings.map((row) => row.name)).toEqual(["Rapid Opening"]);
    });
});

describe("aggregateOpenings", () => {
    test("Overview returns exactly the three most-played openings in order per colour", () => {
        const stats = deriveOverviewStatistics(
            [
                site({
                    openings: [true, false].flatMap((is_player_white) =>
                        [2, 5, 1, 4, 3].map((games) =>
                            opening({
                                is_player_white,
                                opening: `${is_player_white ? "White" : "Black"} Opening ${games}`,
                                won: games,
                            }),
                        ),
                    ),
                }),
            ],
            websiteRatingScales,
        );
        expect(stats.whiteOpenings.map(({ name, games }) => ({ name, games }))).toEqual([
            { name: "White Opening 5", games: 5 },
            { name: "White Opening 4", games: 4 },
            { name: "White Opening 3", games: 3 },
        ]);
        expect(stats.blackOpenings.map(({ name, games }) => ({ name, games }))).toEqual([
            { name: "Black Opening 5", games: 5 },
            { name: "Black Opening 4", games: 4 },
            { name: "Black Opening 3", games: 3 },
        ]);
    });

    test("sums duplicate names and keeps colours apart", () => {
        const rows = [
            opening({ is_player_white: true, opening: "Sicilian Defense", won: 2, drawn: 1 }),
            opening({ is_player_white: true, opening: "Sicilian Defense", won: 1, lost: 1 }),
            opening({ is_player_white: false, opening: "Sicilian Defense", lost: 3 }),
        ];
        expect(aggregateOpenings(rows, "white")).toEqual([
            { name: "Sicilian Defense", games: 5, won: 3, draw: 1, lost: 1 },
        ]);
        expect(aggregateOpenings(rows, "black")).toEqual([
            { name: "Sicilian Defense", games: 3, won: 0, draw: 0, lost: 3 },
        ]);
    });
});

test("extractMonthlyResults sums wins, draws and losses separately per month", () => {
    expect(
        extractMonthlyResults([
            daily({ date: "2026.01.01", won: 2, drawn: 1, lost: 3 }),
            daily({ date: "2026.01.15", won: 1, drawn: 4, lost: 1 }),
            daily({ date: "2026.02.01", won: 5, drawn: 2, lost: 1 }),
        ]),
    ).toEqual([
        { name: "2026-01", count: 12, won: 3, drawn: 5, lost: 4 },
        { name: "2026-02", count: 8, won: 5, drawn: 2, lost: 1 },
    ]);
});

describe("sortOpenings", () => {
    const opening = (name: string, won: number, draw: number, lost: number): OpeningStats => ({
        name,
        games: won + draw + lost,
        won,
        draw,
        lost,
    });
    // Already in games order, as aggregateOpenings returns them.
    const byGames = [
        opening("Ten at 50%", 5, 0, 5),
        opening("Six at 50%", 2, 2, 2),
        opening("Five at 50% b", 2, 1, 2),
        opening("Five at 50% a", 2, 1, 2),
        opening("Five at 100%", 5, 0, 0),
        opening("Four at 100%", 4, 0, 0),
        opening("One at 0%", 0, 0, 1),
    ];
    const names = (openings: OpeningStats[]) => openings.map(({ name }) => name);

    test("games mode keeps the given order", () => {
        expect(sortOpenings(byGames, "games")).toBe(byGames);
    });

    test("the threshold is five games", () => {
        expect(MIN_SCORED_GAMES).toBe(5);
    });

    test("best score ranks openings from five games, ties by games then name, and keeps the rest in games order", () => {
        expect(names(sortOpenings(byGames, "best"))).toEqual([
            "Five at 100%",
            "Ten at 50%",
            "Six at 50%",
            "Five at 50% a",
            "Five at 50% b",
            "Four at 100%",
            "One at 0%",
        ]);
    });

    test("worst score reverses only the ranked group and counts a draw as half a point", () => {
        expect(names(sortOpenings(byGames, "worst"))).toEqual([
            "Ten at 50%",
            "Six at 50%",
            "Five at 50% a",
            "Five at 50% b",
            "Five at 100%",
            "Four at 100%",
            "One at 0%",
        ]);
        expect(
            names(sortOpenings([opening("Draws", 0, 6, 0), opening("Mixed", 2, 0, 3)], "worst")),
        ).toEqual(["Mixed", "Draws"]);
    });

    test("sorting leaves its input untouched", () => {
        const before = names(byGames);
        sortOpenings(byGames, "best");
        expect(names(byGames)).toEqual(before);
    });
});

describe("matchingTimeControls", () => {
    test("collects the raw values of a category from every statistics row, classified per site", () => {
        const row = (time_control: string) => ({ time_control }) as OpeningStatsData;
        const site = (name: string, openings: string[], daily: string[]): SiteStatsData =>
            ({
                site: name,
                player: "Magnus",
                openings: openings.map(row),
                daily: daily.map(row),
                colors: [],
                latest: [],
            }) as unknown as SiteStatsData;
        const info = {
            fide_id: null,
            site_stats_data: [
                // 480+0 is rapid on Lichess and blitz on Chess.com.
                site("Lichess", ["480+0", "300+0", "480+0"], ["900+10"]),
                site("Chess.com", ["480+0", "600+0"], []),
            ],
        };
        const matching = (...selected: PlayerTimeControl[]) =>
            matchingTimeControls(info.site_stats_data, selected);
        expect(matching("rapid")).toEqual(["480+0", "600+0", "900+10"]);
        expect(matching("blitz")).toEqual(["300+0", "480+0"]);
        expect(matching("classical")).toEqual([]);
        expect(matching("classical", "blitz")).toEqual(["300+0", "480+0"]);

        // A game list keeps the sites apart, so Lichess' 480+0 is no blitz game there.
        const all = "All websites";
        expect(siteTimeControls(info, { website: all, timeControls: ["blitz"] })).toEqual({
            lichess: ["300+0"],
            chessCom: ["480+0"],
            other: [],
        });
        expect(siteTimeControls(info, { website: "Lichess", timeControls: [] })).toEqual({
            lichess: ["300+0", "480+0", "900+10"],
            chessCom: [],
            other: [],
        });
        expect(siteTimeControls(info, { website: all, timeControls: [] })).toBeUndefined();
    });

    test("a game without a stated time control is offered as its own category", () => {
        const info = (time_control: string) => ({
            fide_id: null,
            site_stats_data: [
                site({
                    site: "Berlin GER",
                    colors: [color({ is_player_white: true, time_control, won: 1 })],
                }),
                site({
                    site: "Hamburg GER",
                    colors: [color({ is_player_white: true, time_control: "90+30", won: 1 })],
                }),
            ],
        });
        const all = ["All websites", "All accounts"] as const;
        expect(hasUnstatedTimeControl(info(""), ...all)).toBe(true);
        expect(hasUnstatedTimeControl(info("600+5"), ...all)).toBe(false);
        // Only the games the Website and Account filters leave count.
        expect(hasUnstatedTimeControl(info(""), "Berlin GER", all[1])).toBe(true);
        expect(hasUnstatedTimeControl(info(""), "Hamburg GER", all[1])).toBe(false);
        expect(hasUnstatedTimeControl(info(""), all[0], "Nobody")).toBe(false);
        expect(
            siteTimeControls(info(""), { website: all[0], timeControls: ["not_stated"] }),
        ).toEqual({ lichess: [], chessCom: [], other: [""] });
        expect(
            siteTimeControls(info(""), {
                website: all[0],
                timeControls: ["classical", "not_stated"],
            }),
        ).toEqual({ lichess: [], chessCom: [], other: ["", "90+30"] });
    });
});

describe("online statistics", () => {
    test("counts every game with a result, both colours and every site", () => {
        expect(
            playerGameCount({
                fide_id: null,
                site_stats_data: [
                    site({
                        colors: [
                            color({ is_player_white: true, won: 2, drawn: 1, lost: 0 }),
                            color({ is_player_white: false, won: 0, drawn: 0, lost: 4 }),
                        ],
                    }),
                    site({ site: "Chess.com", colors: [color({ is_player_white: true, won: 1 })] }),
                ],
            }),
        ).toBe(8);
        expect(playerGameCount({ fide_id: null, site_stats_data: [] })).toBe(0);
    });

    test("names the account sites present, Lichess first, and no other site", () => {
        expect(
            statisticsSites({
                fide_id: null,
                site_stats_data: [
                    site({ site: "Chess.com" }),
                    site({ site: "Bundesliga" }),
                    site(),
                ],
            }),
        ).toEqual(["lichess", "chesscom"]);
        expect(
            statisticsSites({ fide_id: null, site_stats_data: [site({ site: "Bundesliga" })] }),
        ).toEqual([]);
        expect(websiteOf("lichess")).toBe("Lichess");
        expect(websiteOf("chesscom")).toBe("Chess.com");
    });

    test("the busiest rating line is the site and category with the most rated games", () => {
        expect(
            busiestRatingLine({
                fide_id: null,
                site_stats_data: [
                    site({
                        daily: [
                            daily({
                                date: "2026.11.01",
                                time_control: "180+0",
                                won: 3,
                                max_player_elo: 2100,
                            }),
                            daily({
                                date: "2026.11.02",
                                time_control: "300+3",
                                lost: 1,
                                max_player_elo: 2090,
                            }),
                            // Unrated days add no rating point and do not count.
                            daily({
                                date: "2026.11.03",
                                time_control: "600+0",
                                won: 9,
                                max_player_elo: null,
                            }),
                        ],
                    }),
                    site({
                        site: "Chess.com",
                        daily: [
                            daily({
                                date: "2026.11.04",
                                time_control: "600",
                                drawn: 3,
                                max_player_elo: 1900,
                            }),
                        ],
                    }),
                    // A site without a Website filter cannot be selected.
                    site({
                        site: "Bundesliga",
                        daily: [
                            daily({
                                date: "2026.11.05",
                                time_control: "180+0",
                                won: 50,
                                max_player_elo: 2000,
                            }),
                        ],
                    }),
                ],
            }),
        ).toEqual({ website: "Lichess", timeControl: "blitz" });
        expect(
            busiestRatingLine({
                fide_id: null,
                site_stats_data: [site({ daily: [daily({ date: "2026.11.03", won: 2 })] })],
            }),
        ).toBeNull();
    });
});

const OVER_THE_BOARD = officialRatingScales(fideRatingSystem);

/** The rating lines as shown: label, peak and latest. */
function ratingLines(stats: ReturnType<typeof deriveOverviewStatistics>) {
    return stats.ratings.map(({ scale, peak, latest }) => [
        scale.label(((key: string) => key) as TFunction),
        peak,
        latest,
    ]);
}

describe("ratings of several scales", () => {
    const rated = (
        website: string,
        time_control: string,
        date: string,
        elo: number,
        opponent: number,
        partial: Partial<Pick<DailyStatsData, "event_classes" | "online">> = {},
    ) =>
        site({
            site: website,
            daily: [daily({ time_control, date, won: 1, max_player_elo: elo, ...partial })],
            colors: [
                color({
                    time_control,
                    is_player_white: true,
                    won: 1,
                    rated_won: 1,
                    opponent_elo_sum: opponent,
                    ...partial,
                }),
            ],
            latest: [latest({ time_control, date, game_id: 1, player_elo: elo, ...partial })],
        });
    const accounts = [
        rated("Lichess", "600+0", "2026.01.01", 1600, 1500),
        rated("Lichess", "180+0", "2026.03.01", 2100, 2000),
        rated("Lichess", "180+2", "2026.04.01", 2050, 2000),
        rated("Chess.com", "600", "2026.02.01", 1400, 1300),
    ];

    test("each website and time control has its own peak and latest, and nothing is averaged", () => {
        const stats = deriveOverviewStatistics(accounts, websiteRatingScales);
        expect(ratingLines(stats)).toEqual([
            ["Chess.com · TimeControl.Rapid", 1400, 1400],
            ["Lichess · TimeControl.Blitz", 2100, 2050],
            ["Lichess · TimeControl.Rapid", 1600, 1600],
        ]);
        expect(stats.severalScales).toBe(true);
        for (const side of [stats.total, stats.white, stats.black]) {
            expect(side.averageOpponent).toBeNull();
            expect(side.performance).toBeNull();
        }
        expect(stats.total.games).toBe(4);
    });

    test("filters that leave one scale bring the averages back", () => {
        const filtered = filterPlayerStats(
            { site_stats_data: accounts },
            { website: "Lichess", account: "All accounts", timeControls: ["blitz"] },
        );
        const stats = deriveOverviewStatistics(filtered, websiteRatingScales);
        expect(stats.severalScales).toBe(false);
        expect(ratingLines(stats)).toEqual([["Lichess · TimeControl.Blitz", 2100, 2050]]);
        expect(stats.total.averageOpponent).toBe(2000);
        expect(stats.total.performance).toBe(2800);
    });

    test("opponents rated on a second scale are not averaged with the first", () => {
        const [rapid, blitz] = accounts;
        const stats = deriveOverviewStatistics(
            [rapid, { ...blitz, daily: [], latest: [] }],
            websiteRatingScales,
        );
        expect(ratingLines(stats)).toEqual([["Lichess · TimeControl.Rapid", 1600, 1600]]);
        expect(stats.severalScales).toBe(true);
        expect(stats.total.averageOpponent).toBeNull();
    });

    test("unrated games on a second scale leave the averages of the first", () => {
        const [, blitz] = accounts;
        const unrated = site({
            daily: [daily({ date: "2026.05.01", lost: 1 })],
            colors: [color({ is_player_white: true, lost: 1 })],
        });
        const stats = deriveOverviewStatistics([blitz, unrated], websiteRatingScales);
        expect(stats.severalScales).toBe(false);
        expect(stats.total.averageOpponent).toBe(2000);
        expect(stats.total.games).toBe(2);
    });

    test("a game of a Rapid & Blitz event counts under both kinds", () => {
        const stats = deriveOverviewStatistics(
            [
                rated("Berlin GER", "", "2026.02.01", 2550, 2500, {
                    event_classes: ["blitz", "rapid"],
                }),
            ],
            OVER_THE_BOARD,
        );
        expect(ratingLines(stats)).toEqual([
            ["Databases.FIDE.Rapid", 2550, 2550],
            ["Databases.FIDE.Blitz", 2550, 2550],
        ]);
        expect(stats.total.averageOpponent).toBeNull();
    });

    test("Chess.com keeps its own bounds, and games without a time control come last", () => {
        const stats = deriveOverviewStatistics(
            [
                rated("Chess.com", "", "2026.01.01", 1000, 1000),
                rated("Chess.com", "300+5", "2026.01.02", 1500, 1500),
                rated("Chess.com", "1800", "2026.01.03", 1700, 1700),
                rated("Chess.com", "1/86400", "2026.01.04", 1900, 1900),
            ],
            websiteRatingScales,
        );
        expect(ratingLines(stats)).toEqual([
            ["Chess.com · TimeControl.Blitz", 1500, 1500],
            ["Chess.com · TimeControl.Rapid", 1700, 1700],
            ["Chess.com · TimeControl.Daily", 1900, 1900],
            ["Chess.com · TimeControl.NotStated", 1000, 1000],
        ]);
    });

    test.each(["Chess.com", "Lichess", "https://www.chess.com/game/live/1", "chess.com INT"])(
        "one choice in the time control filter leaves one scale of %s",
        (website) => {
            const info = {
                site_stats_data: ["60+0", "300+5", "600+0", "1800", "1/86400", ""].map(
                    (timeControl) => rated(website, timeControl, "2026.01.01", 1500, 1400),
                ),
            };
            let games = 0;
            for (const timeControl of EVERY_TIME_CONTROL) {
                const filtered = filterPlayerStats(info, {
                    website: "All websites",
                    account: "All accounts",
                    timeControls: [timeControl],
                });
                const stats = deriveOverviewStatistics(filtered, websiteRatingScales);
                games += stats.total.games;
                expect(stats.severalScales).toBe(false);
            }
            expect(games).toBe(6);
        },
    );

    test("games over the board take the FIDE kinds, by the event's name without a time control", () => {
        const stats = deriveOverviewStatistics(
            [
                rated("Berlin GER", "", "2026.02.01", 2550, 2500, { event_classes: ["blitz"] }),
                rated("Paris FRA", "", "2026.01.01", 2700, 2600),
                rated("Berlin GER", "5400+30", "2026.03.01", 2690, 2600),
                rated("Lichess", "180+0", "2026.04.01", 3150, 3000, { online: true }),
            ],
            OVER_THE_BOARD,
        );
        expect(ratingLines(stats)).toEqual([
            ["Databases.FIDE.Standard", 2700, 2690],
            ["Databases.FIDE.Blitz", 2550, 2550],
        ]);
        expect(stats.total.averageOpponent).toBeNull();
    });

    test("every page of one website is one scale, and an unnamed website is called online", () => {
        const online = { online: true };
        const titled = { ...online, event_classes: ["blitz" as const] };
        const stats = deriveOverviewStatistics(
            [
                rated(
                    "https://www.chess.com/game/live/1",
                    "180+1",
                    "2026.01.01",
                    2900,
                    2800,
                    online,
                ),
                rated(
                    "https://www.chess.com/game/live/2",
                    "180+1",
                    "2026.01.02",
                    2950,
                    2800,
                    online,
                ),
                rated("chess.com INT", "", "2026.01.03", 2920, 2800, titled),
                rated("https://play.example.org/a/1", "180+1", "2026.01.01", 2500, 2400, online),
                rated("https://play.example.org/a/2", "180+1", "2026.01.02", 2480, 2400, online),
                rated("?", "180+1", "2026.01.01", 2300, 2200, online),
            ],
            websiteRatingScales,
        );
        expect(ratingLines(stats)).toEqual([
            ["Databases.OpeningTree.Online · TimeControl.Blitz", 2300, 2300],
            ["Chess.com · TimeControl.Blitz", 2950, 2920],
            ["play.example.org · TimeControl.Blitz", 2500, 2480],
        ]);
    });
});

describe("online games of a tournament database player", () => {
    const TOURNAMENT = { time_control: "5400+30" };
    const ONLINE = { time_control: "180+2", online: true };
    const sites = [
        site({
            daily: [
                daily({ ...TOURNAMENT, date: "2024.05.01", won: 1, max_player_elo: 2700 }),
                daily({ ...ONLINE, date: "2024.06.01", lost: 1, max_player_elo: 3150 }),
            ],
            colors: [
                color({
                    ...TOURNAMENT,
                    is_player_white: true,
                    won: 1,
                    rated_won: 1,
                    opponent_elo_sum: 2600,
                }),
                color({
                    ...ONLINE,
                    is_player_white: true,
                    lost: 1,
                    rated_lost: 1,
                    opponent_elo_sum: 3000,
                }),
            ],
            latest: [
                latest({ ...TOURNAMENT, date: "2024.05.01", game_id: 1, player_elo: 2700 }),
                latest({ ...ONLINE, date: "2024.06.01", game_id: 2, player_elo: 3150 }),
            ],
            openings: [
                opening({ ...TOURNAMENT, opening: "Ruy Lopez", is_player_white: true, won: 1 }),
                opening({ ...ONLINE, opening: "Ruy Lopez", is_player_white: true, lost: 1 }),
            ],
        }),
    ];

    test("leaves online ratings out of every rating figure and counts the games", () => {
        const stats = deriveOverviewStatistics(sites, OVER_THE_BOARD);
        expect(stats.ratings[0].peak).toBe(2700);
        expect(stats.ratings[0].latest).toBe(2700);
        expect(stats.total).toEqual({
            games: 2,
            won: 1,
            drawn: 0,
            lost: 1,
            ratedGames: 1,
            averageOpponent: 2600,
            performance: 3400,
        });
        expect(stats.months.map(({ name, count }) => [name, count])).toEqual([
            ["2024-05", 1],
            ["2024-06", 1],
        ]);
        expect(stats.whiteOpenings[0].games).toBe(2);
    });

    test("tells a player with games over the board from one with online games alone", () => {
        expect(hasOverTheBoardGames({ site_stats_data: sites })).toBe(true);
        const onlineAlone = sites.map((group) => ({
            ...group,
            colors: group.colors.filter((row) => row.online),
        }));
        expect(hasOverTheBoardGames({ site_stats_data: onlineAlone })).toBe(false);
    });
});
