/** Local date and time of a version, as the list shows it. */
export function formatVersionTime(createdAt: string, locale: string): string {
    return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(
        new Date(createdAt),
    );
}

/** A file-name-safe local timestamp ("2026-12-01 14.05") for a copy's name. */
export function versionNameStamp(createdAt: string): string {
    const date = new Date(createdAt);
    const pad = (value: number) => String(value).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}.${pad(date.getMinutes())}`;
}
