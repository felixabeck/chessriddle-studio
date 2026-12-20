import { notifications } from "@mantine/notifications";
import type { TFunction } from "i18next";

/** Says how many chapters a started training left out; nothing for none. */
export function notifySkippedChapters(count: number, t: TFunction) {
    if (count === 0) return;
    notifications.show({
        color: "warning",
        message: t("Databases.Preparation.ChaptersSkipped", { count }),
    });
}
