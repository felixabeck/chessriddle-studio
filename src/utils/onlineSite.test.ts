import { expect, test } from "vitest";
import contract from "./onlineSite.contract.json";
import { onlinePlatformOfSite } from "./onlineSite";

test.each(contract.sites.map(({ site, platform }) => [site, platform] as const))(
    "onlinePlatformOfSite(%j) is %j",
    (site, platform) => {
        expect(onlinePlatformOfSite(site)).toBe(platform);
    },
);

test.each([null, undefined])("onlinePlatformOfSite(%j) is null", (site) => {
    expect(onlinePlatformOfSite(site)).toBeNull();
});
