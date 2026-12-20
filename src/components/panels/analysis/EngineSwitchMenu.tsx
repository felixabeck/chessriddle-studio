import { Menu, UnstyledButton } from "@mantine/core";
import { Check, ChevronDown } from "lucide-react";
import { useContext, useState } from "react";
import { useTranslation } from "react-i18next";
import { fitMenuToWindow } from "@/components/common/menuFit";
import { BoardArrangementContext } from "@/components/tabs/BoardTabLayout";
import { engineAreaId } from "@/state/boardArrangement";
import { enginesOutsideList } from "@/state/secondWindow";
import type { Engine } from "@/utils/engines";
import { EngineListIcon } from "./EngineListIcon";
import classes from "./EngineSwitchMenu.module.css";
import { useEngineSwitch } from "./useEngineSwitch";

const FIT_TO_WINDOW = fitMenuToWindow("24rem");

/** A pulled-out engine window's name, as the menu that puts another engine in its place. */
export function EngineSwitchMenu({ engine, engines }: { engine: Engine; engines: Engine[] }) {
  const { t } = useTranslation();
  const switchTo = useEngineSwitch(engine.id);
  const { shownEngineAreas, windowAreas } = useContext(BoardArrangementContext);
  // When two windows trade places this button lives on in the other place, where the menu would
  // take focus back from the window that now stands here.
  const [returnFocus, setReturnFocus] = useState(true);
  const label = t("Board.Analysis.SwitchEngine", { engine: engine.name });
  return (
    <Menu
      position="bottom-start"
      shadow="md"
      withinPortal
      returnFocus={returnFocus}
      onOpen={() => setReturnFocus(true)}
      middlewares={FIT_TO_WINDOW}
      classNames={{ dropdown: classes.menu, itemLabel: classes.menuLabel }}
    >
      <Menu.Target>
        <UnstyledButton
          className={classes.target}
          aria-label={label}
          data-tooltip={label}
          data-engine-switch={engineAreaId(engine.id)}
        >
          <span className={classes.name}>{engine.name}</span>
          <ChevronDown size="0.875rem" className={classes.chevron} aria-hidden />
        </UnstyledButton>
      </Menu.Target>
      <Menu.Dropdown>
        {engines.map((item) => (
          <Menu.Item
            key={item.id}
            aria-current={item.id === engine.id ? "true" : undefined}
            leftSection={
              // Beside the name, the picture's own text would say it twice.
              <span className={classes.icon} aria-hidden>
                <EngineListIcon engine={item} size="1.25rem" />
              </span>
            }
            rightSection={item.id === engine.id && <Check size="0.875rem" aria-hidden />}
            onClick={() => {
              const trades =
                item.id !== engine.id &&
                enginesOutsideList({ shownEngineAreas, windowAreas }).has(engineAreaId(item.id));
              setReturnFocus(!trades);
              void switchTo(item.id);
            }}
          >
            {item.name}
          </Menu.Item>
        ))}
      </Menu.Dropdown>
    </Menu>
  );
}
