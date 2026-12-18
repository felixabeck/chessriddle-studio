import type { Ref } from "react";
import type { BookDiagram, BookPage, PageBox } from "@/bindings";
import type { TabBook } from "@/state/workspaceTypes";
import type { PageArea } from "@/utils/book";
import type { PageSize } from "@/utils/bookLayout";

/** What the toolbar asks of the pages, in either view. */
export interface BookPagesView {
    /** Shows a page from its top, or from a box on it that must be in view. */
    goTo: (page: number, area?: PageArea) => void;
}

/** A searched text on a page; the current hit stands out from the others. */
export interface BookMark {
    area: PageArea;
    current: boolean;
}

/** What the single page and the list have in common. */
export interface BookPagesProps {
    ref: Ref<BookPagesView>;
    tabId: string;
    book: TabBook;
    /** Width ÷ height of every page. */
    ratios: readonly number[];
    /** The room the pages have. It does not change when scroll bars come and go. */
    box: PageSize;
    zoom: number;
    selecting: boolean;
    marks: ReadonlyMap<number, readonly BookMark[]>;
    /** Answers whether the pages change their size. */
    onWheelZoom: (pixels: number) => boolean;
    onPickDiagram: (rendered: BookPage, page: number, diagram: BookDiagram, area: PageArea) => void;
    onRegion: (rendered: BookPage, page: number, area: PageBox) => void;
    onUnavailable: () => void;
}
