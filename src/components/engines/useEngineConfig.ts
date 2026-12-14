import useSWRImmutable from "swr/immutable";
import type { EngineConfig } from "@/bindings";
import { tauri } from "@/platform/tauri";
import type { LocalEngine } from "@/utils/engines";
import { capabilityKey } from "@/utils/pathCapabilities";

/**
 * The UCI options an installed engine advertises, read once per engine binary and shared by
 * every caller through the SWR cache (the Settings page invalidates the "engine-config" keys).
 */
export function useEngineConfig(engine: Pick<LocalEngine, "handle">) {
    return useSWRImmutable<EngineConfig>(["engine-config", capabilityKey(engine.handle)], () =>
        tauri.getEngineConfig(engine.handle),
    );
}
