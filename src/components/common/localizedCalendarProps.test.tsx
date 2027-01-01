import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { StrictCalendarDateInput } from "@/components/coach/StrictCalendarDateInput";
import { ExplorerDateRange } from "@/components/panels/database/options/filterControls";
import type { SupportedLocale } from "@/i18n";
import { catalogueI18n } from "@/tests/catalogues";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import { stubScrollIntoView } from "@/tests/scrollIntoView";
import { timezoneStubTakesEffect } from "@/tests/timezone";
import { buildLocalizedCalendarProps, parseLocalNoon } from "./localizedCalendarProps";
import { PgnDateFilterInput } from "./PgnDateFilterInput";
import { PgnDateInput } from "./PgnDateInput";

let root: Root;
let host: HTMLDivElement;
let restoreScrollIntoView: (() => void) | undefined;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  installMatchMediaStub();
  installResizeObserverStub();
  restoreScrollIntoView = stubScrollIntoView();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  restoreScrollIntoView?.();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

async function flushUi() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

describe("parseLocalNoon", () => {
  test("parses valid YYYY-MM-DD at local noon and rejects malformed or rollover dates", () => {
    const parsed = parseLocalNoon("2024-05-01");
    expect(parsed).not.toBeNull();
    expect(parsed!.getFullYear()).toBe(2024);
    expect(parsed!.getMonth()).toBe(4);
    expect(parsed!.getDate()).toBe(1);
    expect(parsed!.getHours()).toBe(12);

    const earlyYear = parseLocalNoon("0050-05-01");
    expect(earlyYear?.getFullYear()).toBe(50);

    expect(parseLocalNoon("2023-02-29")).toBeNull();
    expect(parseLocalNoon("2024-13-01")).toBeNull();
    expect(parseLocalNoon("not-a-date")).toBeNull();
  });

  const canStubTimezone = timezoneStubTakesEffect();

  describe.runIf(canStubTimezone)("timezone safety in America/New_York", () => {
    beforeEach(() => {
      vi.stubEnv("TZ", "America/New_York");
    });

    test("formats 2024-05-01 as May 1, 2024 instead of April 30", async () => {
      expect(new Date(2024, 0, 1).getTimezoneOffset()).toBe(300);
      const i18n = await catalogueI18n("en-US");
      const props = buildLocalizedCalendarProps("en-US", i18n.t);
      expect(props.getDayAriaLabel("2024-05-01")).toBe("May 1, 2024");
      expect(props.monthLabelFormat("2024-05-01")).toBe("May 2024");
    });
  });
});

describe("buildLocalizedCalendarProps", () => {
  const LOCALE_SAMPLES: Array<{
    locale: SupportedLocale;
    monthLabel: string;
    shortMonth: string;
    monday: string;
    dayAriaContains: string;
  }> = [
    {
      locale: "en-US",
      monthLabel: "May 2024",
      shortMonth: "May",
      monday: "Mon",
      dayAriaContains: "May 15, 2024",
    },
    {
      locale: "de-DE",
      monthLabel: "Mai 2024",
      shortMonth: "Mai",
      monday: "Mo",
      dayAriaContains: "15. Mai 2024",
    },
    {
      locale: "be-BY",
      monthLabel: "май 2024",
      shortMonth: "май",
      monday: "пн",
      dayAriaContains: "15 мая 2024",
    },
    {
      locale: "ru-RU",
      monthLabel: "май 2024 г.",
      shortMonth: "май",
      monday: "пн",
      dayAriaContains: "15 мая 2024",
    },
    {
      locale: "pl-PL",
      monthLabel: "maj 2024",
      shortMonth: "maj",
      monday: "pon.",
      dayAriaContains: "15 maja 2024",
    },
    {
      locale: "hi-IN",
      monthLabel: "मई 2024",
      shortMonth: "मई",
      monday: "सोम",
      dayAriaContains: "15 मई 2024",
    },
    {
      locale: "ja-JP",
      monthLabel: "2024年5月",
      shortMonth: "5月",
      monday: "月",
      dayAriaContains: "2024年5月15日",
    },
    {
      locale: "zh-TW",
      monthLabel: "2024年5月",
      shortMonth: "5月",
      monday: "週一",
      dayAriaContains: "2024年5月15日",
    },
    {
      locale: "nb-NO",
      monthLabel: "mai 2024",
      shortMonth: "mai",
      monday: "man.",
      dayAriaContains: "15. mai 2024",
    },
    // pt-PT uses generic "pt" for weekday abbreviations so headers are "seg.".."dom." instead of "segunda".."domingo".
    {
      locale: "pt-PT",
      monthLabel: "maio de 2024",
      shortMonth: "mai.",
      monday: "seg.",
      dayAriaContains: "15 de maio de 2024",
    },
  ];

  test.each(LOCALE_SAMPLES)(
    "formats month, short month, weekday, day aria-label, and arrow labels for $locale",
    async ({ locale, monthLabel, shortMonth, monday, dayAriaContains }) => {
      const i18n = await catalogueI18n(locale);
      const props = buildLocalizedCalendarProps(locale, i18n.t);

      expect(props.monthLabelFormat("2024-05-01")).toBe(monthLabel);
      expect(props.getMonthControlProps("2024-05-01").children).toBe(shortMonth);
      // 2024-05-13 is a Monday.
      expect(props.weekdayFormat("2024-05-13")).toBe(monday);
      expect(props.getDayAriaLabel("2024-05-15")).toContain(dayAriaContains);
      expect(props.ariaLabels.previousMonth).toBe(i18n.t("Common.Calendar.PreviousMonth"));
      expect(props.ariaLabels.nextMonth).toBe(i18n.t("Common.Calendar.NextMonth"));
      expect(props.ariaLabels.previousYear).toBe(i18n.t("Common.Calendar.PreviousYear"));
      expect(props.ariaLabels.nextYear).toBe(i18n.t("Common.Calendar.NextYear"));
      expect(props.ariaLabels.previousDecade).toBe(i18n.t("Common.Calendar.PreviousDecade"));
      expect(props.ariaLabels.nextDecade).toBe(i18n.t("Common.Calendar.NextDecade"));
    },
  );

  test("falls back safely on malformed locale or date string", async () => {
    const i18n = await catalogueI18n("en-US");
    const props = buildLocalizedCalendarProps("not_a_valid_bcp47_tag!!!", i18n.t);
    expect(props.monthLabelFormat("2024-05-01").length).toBeGreaterThan(0);
    expect(props.monthLabelFormat("invalid")).toBe("invalid");
  });
});

describe("rendered date components", () => {
  test("PgnDateInput renders localized calendar in de-DE across month/year/decade levels, updates on language switch to be-BY, and names arrows in en-US", async () => {
    const i18n = await catalogueI18n("de-DE");
    const be = await catalogueI18n("be-BY");
    const en = await catalogueI18n("en-US");
    i18n.addResourceBundle("be-BY", "translation", be.getResourceBundle("be-BY", "translation"));
    i18n.addResourceBundle("en-US", "translation", en.getResourceBundle("en-US", "translation"));

    await act(async () => {
      root.render(
        <I18nextProvider i18n={i18n}>
          <MantineProvider>
            <PgnDateInput
              value="2024.05.15"
              documentId={1}
              onChange={() => {}}
              readOnly={false}
              aria-label="Date"
            />
          </MantineProvider>
        </I18nextProvider>,
      );
    });

    const input = host.querySelector<HTMLInputElement>('input[aria-label="Date"]')!;
    await act(async () => {
      input.focus();
      input.click();
    });
    await flushUi();

    const dropdown = document.querySelector("[data-dates-dropdown]")!;
    expect(dropdown).not.toBeNull();
    expect(dropdown.textContent).toContain("Mai 2024");
    const weekdays = [...dropdown.querySelectorAll("thead th")].map((th) => th.textContent);
    expect(weekdays.slice(0, 3)).toEqual(["Mo", "Di", "Mi"]);
    expect(dropdown.querySelector('button[aria-label="15. Mai 2024"]')).not.toBeNull();
    expect(dropdown.querySelector('button[aria-label="Vorheriger Monat"]')).not.toBeNull();
    expect(dropdown.querySelector('button[aria-label="Nächster Monat"]')).not.toBeNull();

    // Switch to year level: short month buttons are localized, selected month is preserved, and arrows say year.
    const monthLevelBtn = [...dropdown.querySelectorAll<HTMLButtonElement>("button")].find(
      (btn) => btn.textContent === "Mai 2024",
    )!;
    await act(async () => monthLevelBtn.click());
    await flushUi();
    const mayBtn = [...dropdown.querySelectorAll<HTMLButtonElement>("table button")].find(
      (btn) => btn.textContent === "Mai",
    )!;
    expect(mayBtn).toBeDefined();
    expect(mayBtn.getAttribute("data-selected")).toBe("true");
    expect(dropdown.querySelector('button[aria-label="Vorheriges Jahr"]')).not.toBeNull();
    expect(dropdown.querySelector('button[aria-label="Nächstes Jahr"]')).not.toBeNull();

    // Switch to decade level: arrows say decade.
    const yearLevelBtn = [...dropdown.querySelectorAll<HTMLButtonElement>("button")].find(
      (btn) => btn.textContent === "2024",
    )!;
    await act(async () => yearLevelBtn.click());
    await flushUi();
    expect(dropdown.querySelector('button[aria-label="Vorheriges Jahrzehnt"]')).not.toBeNull();
    expect(dropdown.querySelector('button[aria-label="Nächstes Jahrzehnt"]')).not.toBeNull();

    // Return to month level by clicking 2024 then Mai, then switch language to be-BY.
    const y2024 = [...dropdown.querySelectorAll<HTMLButtonElement>("table button")].find(
      (btn) => btn.textContent === "2024",
    )!;
    await act(async () => y2024.click());
    await flushUi();
    const mMay = [...dropdown.querySelectorAll<HTMLButtonElement>("table button")].find(
      (btn) => btn.textContent === "Mai",
    )!;
    await act(async () => mMay.click());
    await flushUi();

    await act(async () => {
      await i18n.changeLanguage("be-BY");
    });
    await flushUi();
    expect(dropdown.textContent).toContain("май 2024");
    expect(dropdown.querySelector('button[aria-label="Папярэдні месяц"]')).not.toBeNull();
    expect(dropdown.querySelector('button[aria-label="Наступны месяц"]')).not.toBeNull();

    // Switch to en-US and verify English arrows also have accessible names.
    await act(async () => {
      await i18n.changeLanguage("en-US");
    });
    await flushUi();
    expect(dropdown.querySelector('button[aria-label="Previous month"]')).not.toBeNull();
    expect(dropdown.querySelector('button[aria-label="Next month"]')).not.toBeNull();
  });

  test("PgnDateFilterInput and StrictCalendarDateInput render localized de-DE calendars and named arrows", async () => {
    const i18n = await catalogueI18n("de-DE");

    await act(async () => {
      root.render(
        <I18nextProvider i18n={i18n}>
          <MantineProvider>
            <PgnDateFilterInput
              value="2024.05.15"
              onChange={() => {}}
              placeholder="Start"
              popoverProps={{ withinPortal: false }}
            />
          </MantineProvider>
        </I18nextProvider>,
      );
    });

    const filterInput = host.querySelector<HTMLInputElement>('input[placeholder="Start"]')!;
    await act(async () => {
      filterInput.focus();
      filterInput.click();
    });
    await flushUi();

    const filterDropdown = host.querySelector("[data-dates-dropdown]")!;
    expect(filterDropdown).not.toBeNull();
    expect(filterDropdown.textContent).toContain("Mai 2024");
    expect(filterDropdown.querySelector('button[aria-label="15. Mai 2024"]')).not.toBeNull();
    expect(filterDropdown.querySelector('button[aria-label="Vorheriger Monat"]')).not.toBeNull();
    expect(filterDropdown.querySelector('button[aria-label="Nächster Monat"]')).not.toBeNull();

    await act(async () => {
      root.render(
        <I18nextProvider i18n={i18n}>
          <MantineProvider>
            <StrictCalendarDateInput
              label="Due"
              value="2024-05-15"
              onChange={() => {}}
              testId="strict-date"
            />
          </MantineProvider>
        </I18nextProvider>,
      );
    });

    const strictInput = host.querySelector<HTMLInputElement>('[data-testid="strict-date"]')!;
    await act(async () => {
      strictInput.focus();
      strictInput.click();
    });
    await flushUi();

    const strictDropdown = document.querySelector("[data-dates-dropdown]")!;
    expect(strictDropdown).not.toBeNull();
    expect(strictDropdown.textContent).toContain("Mai 2024");
    expect(strictDropdown.querySelector('button[aria-label="15. Mai 2024"]')).not.toBeNull();
    expect(strictDropdown.querySelector('button[aria-label="Vorheriger Monat"]')).not.toBeNull();
    expect(strictDropdown.querySelector('button[aria-label="Nächster Monat"]')).not.toBeNull();
  });

  test("ExplorerDateRange localizes MonthPickerInput (field value, placeholder, month buttons, arrows) and YearPickerInput arrows in de-DE", async () => {
    const i18n = await catalogueI18n("de-DE");

    await act(async () => {
      root.render(
        <I18nextProvider i18n={i18n}>
          <MantineProvider>
            <ExplorerDateRange
              precision="month"
              value={{ since: new Date("2024-05-01"), until: undefined }}
              onChange={() => {}}
            />
          </MantineProvider>
        </I18nextProvider>,
      );
    });

    // MonthPickerInput field value is localized ("Mai 2024") and null until keeps placeholder.
    const fromBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (btn) => btn.textContent === "Mai 2024",
    )!;
    expect(fromBtn).toBeDefined();
    expect(host.textContent).toContain(i18n.t("Common.EndDate"));

    await act(async () => fromBtn.click());
    await flushUi();

    const monthDropdown = host.querySelector("[data-dates-dropdown]")!;
    expect(monthDropdown).not.toBeNull();
    const mayControl = [...monthDropdown.querySelectorAll<HTMLButtonElement>("table button")].find(
      (btn) => btn.textContent === "Mai",
    )!;
    expect(mayControl).toBeDefined();
    expect(mayControl.getAttribute("data-selected")).toBe("true");
    expect(monthDropdown.querySelector('button[aria-label="Vorheriges Jahr"]')).not.toBeNull();
    expect(monthDropdown.querySelector('button[aria-label="Nächstes Jahr"]')).not.toBeNull();

    // YearPickerInput arrows are localized in de-DE.
    await act(async () => {
      root.render(
        <I18nextProvider i18n={i18n}>
          <MantineProvider>
            <ExplorerDateRange
              precision="year"
              value={{ since: new Date("2024-01-01"), until: undefined }}
              onChange={() => {}}
            />
          </MantineProvider>
        </I18nextProvider>,
      );
    });

    const yearFromBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (btn) => btn.textContent === "2024",
    )!;
    expect(yearFromBtn).toBeDefined();
    await act(async () => yearFromBtn.click());
    await flushUi();

    const yearDropdown = host.querySelector("[data-dates-dropdown]")!;
    expect(yearDropdown).not.toBeNull();
    expect(yearDropdown.querySelector('button[aria-label="Vorheriges Jahrzehnt"]')).not.toBeNull();
    expect(yearDropdown.querySelector('button[aria-label="Nächstes Jahrzehnt"]')).not.toBeNull();
  });
});
