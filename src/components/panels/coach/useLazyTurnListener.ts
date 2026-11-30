import { useStore } from "jotai";
import { warnSafely } from "@/platform/errors";
import { useTauriListener } from "@/platform/useTauriListener";

type Atoms = ReturnType<typeof useStore>;

/**
 * Subscribes once to a turn-event channel and dispatches each payload into a lazily loaded
 * turn-state module.
 */
export function useLazyTurnListener<Payload, Module>({
    subscribe,
    load,
    apply,
    errorLabel,
}: {
    subscribe: (handler: (event: { payload: Payload }) => void) => Promise<() => void>;
    load: () => Promise<Module>;
    apply: (module: Module, atoms: Atoms, payload: Payload) => void;
    errorLabel: string;
}) {
    const atoms = useStore();
    useTauriListener(
        subscribe,
        async (event) => {
            const module = await load();
            apply(module, atoms, event.payload);
        },
        { onError: (error) => warnSafely(`${errorLabel}: ${error.message}`) },
    );
}
