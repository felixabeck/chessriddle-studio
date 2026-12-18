import LichessLogo from "@/components/home/LichessLogo";
import { EngineIcon } from "@/components/common/iconCatalog";
import type { Engine } from "@/utils/engines";

/** What stands for an engine without a picture of its own: its service's logo, or a generic icon. */
export function EngineDefaultIcon({
  engine,
  size,
}: {
  engine: Pick<Engine, "type" | "name">;
  size: string;
}) {
  switch (engine.type) {
    case "lichess":
      return <LichessLogo size={size} />;
    case "chessdb":
      return (
        <img
          src="/engines/chessdb.svg"
          alt={engine.name}
          style={{ width: size, height: size, flexShrink: 0 }}
        />
      );
    case "local":
      return <EngineIcon size={size} />;
  }
}
