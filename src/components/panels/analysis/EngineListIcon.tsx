import { Cloud } from "lucide-react";
import { EngineIcon } from "@/components/common/iconCatalog";
import EnginePortrait from "@/components/engines/EnginePortrait";
import type { Engine } from "@/utils/engines";

/** An engine's picture, or a generic cloud or engine icon, at the size of a list entry. */
export function EngineListIcon({ engine, size }: { engine: Engine; size: string }) {
  return (
    <EnginePortrait
      engine={engine}
      imageProps={{ w: size }}
      fallback={engine.type !== "local" ? <Cloud size={size} /> : <EngineIcon size={size} />}
    />
  );
}
