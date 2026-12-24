import type { Token } from "@/bindings";

const SUFFIX_NAGS: Record<string, number> = { "!": 1, "?": 2, "!!": 3, "??": 4, "!?": 5, "?!": 6 };

/** Lexes plain PGN headers and movetext for unit fixtures. */
export function lex(pgn: string): Token[] {
    const tokens: Token[] = [];
    let rest = pgn.trimStart();
    while (rest.startsWith("[")) {
        const quoted = /^\[(\S+)\s+"([^"]*)"\]/.exec(rest);
        if (quoted) {
            tokens.push({ type: "Header", value: { tag: quoted[1], value: quoted[2] } });
            rest = rest.slice(quoted[0].length).trimStart();
            continue;
        }
        const end = rest.indexOf("]");
        if (end === -1) break;
        rest = rest.slice(end + 1).trimStart();
    }
    for (const [part] of rest.matchAll(/\{[^}]*\}|[()*]|[^\s(){}]+/g)) {
        if (part.startsWith("{")) tokens.push({ type: "Comment", value: part.slice(1, -1) });
        else if (part === "(") tokens.push({ type: "ParenOpen" });
        else if (part === ")") tokens.push({ type: "ParenClose" });
        else if (/^(\*|1-0|0-1|1\/2-1\/2)$/.test(part))
            tokens.push({ type: "Outcome", value: part });
        else if (/^\$\d+$/.test(part)) tokens.push({ type: "Nag", value: part });
        else if (!/^\d+\.+$/.test(part)) {
            // A move-quality suffix is its own NAG token, as the native lexer emits it.
            const suffixed = /^(.*?[^!?])(!!|\?\?|!\?|\?!|!|\?)$/.exec(part);
            tokens.push({ type: "San", value: suffixed ? suffixed[1] : part });
            if (suffixed) tokens.push({ type: "Nag", value: `$${SUFFIX_NAGS[suffixed[2]]}` });
        }
    }
    return tokens;
}
