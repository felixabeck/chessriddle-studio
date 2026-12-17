import { useEffect, useRef, useState } from "react";
import type { AccountError, WebsitePage } from "@/bindings";
import { ChessRiddleCommandError } from "@/platform/chessriddle";
import { tauri } from "@/platform/tauri";

/** Opens pages of the website in the browser, one at a time, and keeps the last failure. */
export function useWebsitePage() {
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<AccountError | null>(null);
    const mounted = useRef(false);
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
        };
    }, []);
    const open = async (page: WebsitePage) => {
        if (pending) return;
        setPending(true);
        let failure: AccountError | null = null;
        try {
            await tauri.chessriddleOpenPage(page);
        } catch (cause) {
            failure = new ChessRiddleCommandError(cause).code;
        }
        if (!mounted.current) return;
        setError(failure);
        setPending(false);
    };
    return { pending, error, open: (page: WebsitePage) => void open(page) };
}
