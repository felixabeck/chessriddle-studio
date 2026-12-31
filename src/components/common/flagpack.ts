export async function loadFlagpack() {
    const Flags = await import("mantine-flagpack");
    return Object.entries(Flags).map(([key, value]) => ({
        region: key.replace("Flag", ""),
        component: value,
    }));
}
