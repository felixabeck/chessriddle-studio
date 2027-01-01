import { Group, Loader, Text, TextInput } from "@mantine/core";
import { ChevronDown, ChevronUp, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { IconAction } from "@/components/common/IconAction";
import { bookFailureMessage } from "./bookFailure";
import { type BookSearchState, MAX_SEARCH_CHARS, type useBookSearch } from "./useBookSearch";
import classes from "./BookPanel.module.css";

/** The search row under the book's toolbar: the text, where the player is among the hits, and the steps. */
export function BookSearchBar({ search }: { search: ReturnType<typeof useBookSearch> }) {
  const { t } = useTranslation();
  const { query, setQuery, state, step, toggle } = search;
  const hits = state.status === "done" ? state.found.hits.length : 0;
  return (
    <Group
      gap="xs"
      px="xs"
      py={6}
      className={classes.toolbar}
      role="search"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        toggle();
      }}
    >
      <TextInput
        size="xs"
        className={classes.searchField}
        value={query}
        onChange={(event) => setQuery(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          step(event.shiftKey ? -1 : 1);
        }}
        maxLength={MAX_SEARCH_CHARS}
        placeholder={t("Book.Search.Placeholder")}
        aria-label={t("Book.Search.Placeholder")}
        data-autofocus
        autoFocus
        data-testid="book-search-field"
      />
      <SearchStatus state={state} />
      <Group gap={4} wrap="nowrap" ml="auto">
        <IconAction
          label={t("Book.Search.Previous")}
          variant="default"
          disabled={hits < 2}
          onClick={() => step(-1)}
        >
          <ChevronUp size="1rem" />
        </IconAction>
        <IconAction
          label={t("Book.Search.Next")}
          variant="default"
          disabled={hits < 2}
          onClick={() => step(1)}
        >
          <ChevronDown size="1rem" />
        </IconAction>
        <IconAction label={t("Book.Search.Close")} variant="subtle" onClick={toggle}>
          <X size="1rem" />
        </IconAction>
      </Group>
      <UnsearchedPages state={state} />
    </Group>
  );
}

/** Beside a result of a book of which only some pages have text: how many the search passed over. */
function UnsearchedPages({ state }: { state: BookSearchState }) {
  const { t } = useTranslation();
  if (state.status !== "done" || !state.found.hasText || state.found.unsearchedPages === 0) {
    return null;
  }
  return (
    <Text size="xs" c="dimmed" w="100%" role="status" data-testid="book-search-unsearched">
      {t("Book.Search.Unsearched", { count: state.found.unsearchedPages })}
    </Text>
  );
}

function SearchStatus({ state }: { state: BookSearchState }) {
  const { t } = useTranslation();
  if (state.status === "idle") return null;
  if (state.status === "searching") {
    return <Loader size="xs" role="status" aria-label={t("Book.Search.Running")} />;
  }
  if (state.status === "failed") {
    return (
      <Text size="sm" c="danger" role="alert">
        {bookFailureMessage(state.error, t)}
      </Text>
    );
  }
  const { hits, more, hasText } = state.found;
  const position = { current: state.current + 1, total: hits.length };
  return (
    <Text size="sm" c="dimmed" role="status" data-testid="book-search-status">
      {!hasText
        ? t("Book.Search.NoText")
        : hits.length === 0
          ? t("Book.Search.NoHits")
          : more
            ? t("Book.Search.PositionOfMore", position)
            : t("Book.Search.Position", position)}
    </Text>
  );
}
