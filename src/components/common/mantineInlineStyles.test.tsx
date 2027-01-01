import { Box, MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import { installMatchMediaStub } from "@/tests/matchMedia";

// Covers patches/@mantine__core@8.3.14.patch: a responsive property lives in a generated <style>
// element, and writing that element again makes WebKit restyle the whole window.
test("a responsive property writes its generated style again only when its value changes", async () => {
  installMatchMediaStub();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const show = (wide: string, label: string) =>
    act(async () =>
      root.render(
        <MantineProvider>
          <Box p={{ base: "1em", sm: wide }}>{label}</Box>
        </MantineProvider>,
      ),
    );
  const styles = () => host.querySelector('style[data-mantine-styles="inline"]')!;
  try {
    await show("2em", "first");
    const written = styles().firstChild;
    expect(styles().textContent).toContain("2em");
    await show("2em", "second");
    expect(host.textContent).toContain("second");
    expect(styles().firstChild).toBe(written);
    await show("3em", "third");
    expect(styles().textContent).toContain("3em");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
