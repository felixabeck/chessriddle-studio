import { Button, Stack, Text } from "@mantine/core";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { runUnlessCancelled } from "@/components/files/notifyError";
import type { AccountFetchProblem } from "@/state/accountFetchProblems";
import { opponentProviderName } from "@/state/opponentLinks";
import { accountFailureMessage } from "@/state/accountFailure";

function reason(problem: AccountFetchProblem, site: string, username: string, t: TFunction) {
  switch (problem) {
    case "noConnection":
      return t("Common.RemoteRequest.NoAnswer");
    case "linkNeeded":
      return t("Home.Accounts.FetchNeedsLink");
    case "other":
      return null;
    default:
      return accountFailureMessage(t, problem, { site, username });
  }
}

/** The quiet line that explains why an account's new games are missing. */
export function AccountFetchNotice({
  problem,
  type,
  username,
  onLink,
}: {
  problem: AccountFetchProblem;
  type: "lichess" | "chesscom";
  username: string;
  onLink: () => Promise<void>;
}) {
  const { t } = useTranslation();
  return (
    <Stack gap={4} align="flex-start">
      <Text size="xs" c="dimmed" miw={0} className="wrap-anywhere">
        {[t("Home.Accounts.FetchFailed"), reason(problem, opponentProviderName(type), username, t)]
          .filter(Boolean)
          .join(" ")}
      </Text>
      {problem === "linkNeeded" && (
        <Button
          variant="default"
          size="compact-xs"
          className="wrap-button"
          onClick={() => void runUnlessCancelled(t("Common.Error"), onLink, "files")}
        >
          {t("Collections.Migrate")}
        </Button>
      )}
    </Stack>
  );
}
