import { EngineDefaultIcon } from "@/components/engines/EngineDefaultIcon";
import EnginePortrait from "@/components/engines/EnginePortrait";
import type { Engine } from "@/utils/engines";

/** An engine's picture, or its default icon, at the size of a list entry. */
export function EngineListIcon({ engine, size }: { engine: Engine; size: string }) {
  return (
    <EnginePortrait
      engine={engine}
      imageProps={{ w: size }}
      fallback={<EngineDefaultIcon engine={engine} size={size} />}
    />
  );
}
