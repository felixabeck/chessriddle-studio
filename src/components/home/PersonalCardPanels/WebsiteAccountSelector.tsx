import { Group, Select } from "@mantine/core";
import { useTranslation } from "react-i18next";
import type { AccountSite } from "@/utils/session";
import { SiteLogos, siteLogosWidth } from "../SiteLogo";
import { ALL_ACCOUNTS, ALL_WEBSITES, WEBSITE_SITE } from "./overviewStatistics";
import filterClasses from "./StatisticsFilters.module.css";
import type { useWebsiteAccountFilter } from "./useWebsiteAccountFilter";

const WebsiteAccountSelector = ({
  sites,
  websites,
  website,
  accounts,
  account,
  setWebsite,
  setAccount,
}: ReturnType<typeof useWebsiteAccountFilter>) => {
  const { t } = useTranslation();
  // The logos a Website filter value stands for; "All websites" shows every site the player has.
  const filterLogoSites = (value: string | null): AccountSite[] =>
    value === ALL_WEBSITES ? sites : value && WEBSITE_SITE[value] ? [WEBSITE_SITE[value]] : [];

  return (
    <>
      <Select
        classNames={{ dropdown: filterClasses.dropdown }}
        pt="lg"
        label={t("Home.Accounts.Website")}
        value={website}
        onChange={setWebsite}
        data={websites}
        allowDeselect={false}
        // A rating source without a site logo, such as FIDE, keeps its label at the left edge.
        leftSection={
          filterLogoSites(website).length > 0 ? (
            <SiteLogos sites={filterLogoSites(website)} decorative />
          ) : undefined
        }
        leftSectionWidth={siteLogosWidth(filterLogoSites(website).length) || undefined}
        renderOption={({ option }) => (
          <Group gap="xs" wrap="nowrap">
            <SiteLogos sites={filterLogoSites(option.value)} decorative />
            {option.label}
          </Group>
        )}
      />
      {website !== ALL_WEBSITES && accounts.filter((a) => a !== ALL_ACCOUNTS).length > 1 && (
        <Select
          classNames={{ dropdown: filterClasses.dropdown }}
          pt="lg"
          label={t("Home.Accounts.Account")}
          value={account}
          onChange={setAccount}
          data={accounts.map((value) => ({
            value,
            label: value === ALL_ACCOUNTS ? t("Home.Accounts.AllAccounts") : value,
          }))}
          allowDeselect={false}
        />
      )}
    </>
  );
};

export default WebsiteAccountSelector;
