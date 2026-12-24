import { MantineProvider } from "@mantine/core";
import { useForm } from "@mantine/form";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { localEngineSchema, type LocalEngine } from "@/utils/engines";
import EngineForm from "./EngineForm";

vi.mock("@/platform/tauri", () => ({ tauri: {} }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement;
let root: Root;
const submitted = vi.fn<(engine: LocalEngine) => void>();

/** The form as "add from file" mounts it, with the real Mantine field and form. */
function AddForm() {
  const form = useForm<LocalEngine>({
    initialValues: {
      type: "local",
      id: "own",
      name: "Own engine",
      version: "",
      handle: { id: { id: "own" }, kind: "engine" },
      filename: "own",
      elo: undefined,
    },
  });
  return <EngineForm form={form} submitLabel="Add" onSubmit={submitted} />;
}

async function type(text: string) {
  await act(async () => {
    const input = host.querySelector<HTMLInputElement>(
      'input[placeholder="Engines.Add.Elo.Desc"]',
    )!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function submit() {
  await act(async () => host.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
}

beforeEach(async () => {
  installMatchMediaStub();
  submitted.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      <MantineProvider>
        <AddForm />
      </MantineProvider>,
    ),
  );
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test.each([
  ["untouched", [], undefined],
  ["typed", ["3500"], 3500],
  ["typed and cleared", ["3500", ""], undefined],
])("an engine with an %s Elo can be stored", async (_case, texts, elo) => {
  for (const text of texts) await type(text);
  await submit();
  const engine = submitted.mock.calls[0][0];
  expect(engine.elo).toBe(elo);
  expect(localEngineSchema.safeParse(engine).success).toBe(true);
});
