import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Engine, LocalEngine } from "@/utils/engines";

const mocks = vi.hoisted(() => ({
  widgetProps: new Map<string, Record<string, unknown>>(),
  spinBounds: new Map<string, { min?: number; max?: number }>(),
  fileExists: vi.fn(),
  navigate: vi.fn(),
  notifyUnlessCancelled: vi.fn(),
  retireEngine: vi.fn(),
  getEngineConfig: vi.fn(),
  issueEngineImage: vi.fn(),
  issueEngineResource: vi.fn(),
  engineResourceAvailable: vi.fn(),
  reconcileEngineAttachments: vi.fn(),
  confirmRemoval: vi.fn<() => Promise<void>>(),
  selected: 0,
}));

vi.mock("@/platform/tauri", () => ({
  tauri: {
    fileExists: mocks.fileExists,
    getEngineConfig: mocks.getEngineConfig,
    retireEngine: mocks.retireEngine,
    issueEngineImage: mocks.issueEngineImage,
    issueEngineResource: mocks.issueEngineResource,
    engineResourceAvailable: mocks.engineResourceAvailable,
    reconcileEngineAttachments: mocks.reconcileEngineAttachments,
  },
}));
vi.mock("@/components/files/notifyError", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/files/notifyError")>()),
  notifyUnlessCancelled: mocks.notifyUnlessCancelled,
  runUnlessCancelled: async (title: string, action: () => Promise<unknown>) => {
    try {
      return await action();
    } catch (error) {
      if (!(error instanceof Error && error.message === "Cancellation")) {
        mocks.notifyUnlessCancelled(title, error);
      }
      return undefined;
    }
  },
}));
import EnginesPage, { EngineName } from "./EnginesPage";

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => mocks.navigate }));
vi.mock("@/hooks/useScaledMaxWidth", () => ({ useScaledMaxWidth: () => false }));
vi.mock("@/routes/engines", () => ({
  Route: { useSearch: () => ({ selected: mocks.selected }) },
}));
vi.mock("react-i18next", async () => {
  const { default: catalogue } = await import("../../translation/en-US.json");
  return {
    useTranslation: () => ({
      t: (key: string, options?: { defaultValue?: string; count?: number }) =>
        options?.defaultValue ??
        { "Common.Error": "Error", "Engines.Program.Unavailable": "(program gone)" }[key] ??
        (key.startsWith("Engines.Options.") || key === "Engines.Settings.ExpertSettings"
          ? (catalogue.translation as Record<string, string>)[
              options?.count === undefined ? key : `${key}_${options.count === 1 ? "one" : "other"}`
            ]?.replace("{{count}}", String(options?.count))
          : undefined) ??
        key,
    }),
  };
});
vi.mock("@mantine/core", () => ({
  Alert: ({ children }: { children: React.ReactNode }) => <div role="alert">{children}</div>,
  Button: ({ children, onClick, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button type="button" onClick={onClick} {...props}>
      {children}
    </button>
  ),
  Center: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Checkbox: ({
    label,
    description,
    ...props
  }: React.InputHTMLAttributes<HTMLInputElement> & {
    label: string;
    description?: React.ReactNode;
  }) => (
    <label>
      <span>{label}</span>
      <input type="checkbox" aria-label={label} {...props} />
      {description}
    </label>
  ),
  Collapse: ({
    children,
    in: opened,
    id,
  }: {
    children: React.ReactNode;
    in: boolean;
    id: string;
  }) => (opened ? <div id={id}>{children}</div> : null),
  Divider: () => <hr />,
  Group: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Input: Object.assign(
    ({ "aria-label": label }: { "aria-label"?: string }) => <input aria-label={label} />,
    {
      Wrapper: ({
        children,
        label,
        description,
      }: {
        children: React.ReactNode;
        label: string;
        description?: React.ReactNode;
      }) => (
        <div data-option-label={label}>
          {label}
          {description}
          {children}
        </div>
      ),
    },
  ),
  JsonInput: () => <textarea />,
  NumberInput: ({
    label,
    description,
    value,
    onChange,
    onBlur,
    min,
    max,
    allowDecimal,
  }: {
    label: string;
    description?: React.ReactNode;
    value: number | string;
    onChange: (value: number | string) => void;
    onBlur?: (event: React.FocusEvent<HTMLInputElement>) => void;
    min?: number;
    max?: number;
    allowDecimal?: boolean;
  }) => {
    mocks.widgetProps.set(label, { allowDecimal });
    mocks.spinBounds.set(label, { min, max });
    return (
      <label>
        <span>{label}</span>
        <input
          type="number"
          aria-label={label}
          value={value}
          min={min}
          max={max}
          onBlur={onBlur}
          // Mantine reports a cleared field as "", not as a number.
          onChange={(event) =>
            onChange(event.currentTarget.value === "" ? "" : Number(event.currentTarget.value))
          }
        />
        {description}
      </label>
    );
  },
  Paper: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  ScrollArea: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Select: ({
    label,
    description,
    data = [],
    value,
    onChange,
    allowDeselect,
  }: {
    label: string;
    description?: React.ReactNode;
    data?: string[];
    value?: string | null;
    onChange?: (value: string | null) => void;
    allowDeselect?: boolean;
  }) => {
    mocks.widgetProps.set(label, { allowDeselect });
    return (
      <label>
        <span>{label}</span>
        <select
          aria-label={label}
          value={value ?? ""}
          // The empty entry stands for Mantine's deselect, which reports null.
          onChange={(event) => onChange?.(event.currentTarget.value || null)}
        >
          <option value="" />
          {data.map((item) => (
            <option key={item} value={item}>
              {item}
            </option>
          ))}
        </select>
        {description}
      </label>
    );
  },
  SimpleGrid: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Space: () => null,
  Stack: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Text: ({ children, c }: { children: React.ReactNode; c?: string }) => (
    <span data-color={c}>{children}</span>
  ),
  TextInput: ({
    label,
    description,
    value,
    readOnly,
    onChange,
  }: React.InputHTMLAttributes<HTMLInputElement> & {
    label: string;
    description?: React.ReactNode;
  }) => (
    <label>
      <span>{label}</span>
      <input aria-label={label} value={value} readOnly={readOnly} onChange={onChange} />
      {description}
    </label>
  ),
  ThemeIcon: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Title: ({ children }: { children: React.ReactNode }) => <h1>{children}</h1>,
  UnstyledButton: ({ children }: { children: React.ReactNode }) => <button>{children}</button>,
}));
vi.mock("./EngineColorPicker", () => ({ EngineColorPicker: () => null }));
vi.mock("lucide-react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("lucide-react")>()),
  ChevronDown: () => null,
  ChevronRight: () => null,
  Copy: () => null,
  Brain: () => <svg aria-label="cpu" />,
  Folder: () => null,
  ImagePlus: () => null,
  Plus: () => null,
  Search: () => null,
}));
vi.mock("../common/LocalImage", () => ({ default: () => <img alt="engine" /> }));
vi.mock("../common/ConfirmModal", () => ({
  default: ({
    opened,
    onConfirm,
    onClose,
  }: {
    opened: boolean;
    onConfirm: () => Promise<void>;
    onClose: () => void;
  }) => {
    mocks.confirmRemoval.mockImplementation(onConfirm);
    return opened ? (
      <button
        type="button"
        data-testid="confirm-remove"
        onClick={() => {
          void mocks.confirmRemoval().then(onClose);
        }}
      >
        confirm
      </button>
    ) : null;
  },
}));
vi.mock("../common/AppModal", () => ({ default: () => null, AppModal: () => null }));
vi.mock("../common/GenericCard", () => ({ default: () => null }));
vi.mock("../common/GoModeInput", () => ({
  default: ({ help }: { help?: React.ReactNode }) => <p data-testid="go-help">{help}</p>,
}));
vi.mock("../common/OpenFolderButton", () => ({ default: () => null }));
vi.mock("../panels/analysis/LinesSlider", () => ({
  default: ({ ariaLabel }: { ariaLabel?: string }) => <div role="group" aria-label={ariaLabel} />,
}));
vi.mock("./AddEngine", () => ({ default: () => null }));
vi.mock("@/components/common/IconAction", () => ({
  IconAction: ({ label, onClick }: { label: string; onClick?: () => void }) => (
    <button type="button" aria-label={label} onClick={onClick} />
  ),
}));

let atomEngines: Engine[] = [];
type TestUpdate = ((prev: Engine[]) => Engine[] | Promise<Engine[]>) | { removeLocalId: string };
const setAtomEngines = vi.fn(async (update: TestUpdate) => {
  await publishEngines(update);
  return { operationId: "save", key: "engines", saved: true, synchronized: true };
});
vi.mock("jotai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("jotai")>()),
  useAtom: () => [atomEngines, setAtomEngines],
  useSetAtom: () => setAtomEngines,
  useStore: () => ({ get: () => atomEngines }),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function makeEngine(handleId: string): LocalEngine {
  return {
    type: "local",
    id: "engine-id",
    name: "Stockfish",
    version: "17",
    handle: { id: { id: handleId }, kind: "engine" },
    filename: "stockfish",
    settings: [
      { type: "string", name: "MultiPV", value: "1" },
      { type: "string", name: "Threads", value: "1" },
      { type: "string", name: "Hash", value: "16" },
    ],
  };
}

let host: HTMLDivElement;
let root: Root;
let settingsMounted = false;

function renderSettingsPage() {
  settingsMounted = true;
  root.render(
    <SWRConfig value={{ shouldRetryOnError: false }}>
      <EnginesPage />
    </SWRConfig>,
  );
}

async function publishEngines(update: TestUpdate) {
  atomEngines =
    typeof update === "function"
      ? await update(atomEngines)
      : atomEngines.filter(
          (engine) => engine.type !== "local" || engine.id !== update.removeLocalId,
        );
  if (settingsMounted) {
    act(() => renderSettingsPage());
  }
}

async function unmount() {
  await act(async () => {
    settingsMounted = false;
    root.unmount();
  });
}

async function render(engine: Engine) {
  await act(async () => {
    root.render(
      <SWRConfig value={{ shouldRetryOnError: false }}>
        <EngineName engine={engine} />
      </SWRConfig>,
    );
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function renderSettings() {
  await act(async () => {
    renderSettingsPage();
  });
  await vi.waitFor(() => expect(mocks.getEngineConfig).toHaveBeenCalled());
  expect(host.querySelector('input[aria-label="Common.Search"]')).not.toBeNull();
}

function resource(id: string, kind: "file" | "directory") {
  return { id: { id }, kind, displayName: id } as const;
}

function resourceButton(label: string) {
  return [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.getAttribute("aria-label") === label || button.textContent === label,
  );
}

const ADD_TABLES = "Common.Add: Endgame tablebase folders";

/** Settings of an engine whose options `settings` already hold attached files or folders. */
async function renderAttached(settings: NonNullable<LocalEngine["settings"]>) {
  const engine = makeEngine(crypto.randomUUID()); // The option list is cached per binary.
  atomEngines = [{ ...engine, settings: [...engine.settings!, ...settings] }];
  await renderSettings();
  await expandExpert();
}

async function expandExpert() {
  await act(async () => {
    const toggle = host.querySelector<HTMLButtonElement>('button[aria-expanded="false"]');
    expect(toggle).not.toBeNull();
    toggle!.click();
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.retireEngine.mockReset().mockResolvedValue(undefined);
  mocks.reconcileEngineAttachments.mockResolvedValue(undefined);
  mocks.issueEngineResource.mockReset();
  mocks.engineResourceAvailable.mockReset().mockResolvedValue(true);
  mocks.getEngineConfig.mockResolvedValue({
    name: "Stockfish",
    options: [
      { type: "string", value: { name: "SyzygyPath", default: null } },
      { type: "string", value: { name: "EvalFile", default: null } },
    ],
  });
  mocks.selected = 0;
  settingsMounted = false;
  setAtomEngines.mockImplementation(async (update) => {
    await publishEngines(update);
    return { operationId: "save", key: "engines", saved: true, synchronized: true };
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await unmount();
  host.remove();
});

describe("EngineName binary inspection state", () => {
  test("renders no status when the engine file is present", async () => {
    const engine = makeEngine("engine-capability-present");
    mocks.fileExists.mockResolvedValue(true);
    await render(engine);

    expect(mocks.fileExists).toHaveBeenCalledWith(engine.handle.id);
    expect(host.textContent).toContain("Stockfish");
    expect(host.textContent).not.toContain("(program gone)");
    expect(host.textContent).not.toContain("(Error)");
    expect(host.querySelector('[data-color="danger"]')).toBeNull();
  });

  test("says so when the program file is missing or replaced", async () => {
    const engine = makeEngine("engine-capability-missing");
    mocks.fileExists.mockResolvedValue(false);
    await render(engine);

    expect(mocks.fileExists).toHaveBeenCalledWith(engine.handle.id);
    expect(host.textContent).toContain("(program gone)");
    expect(host.querySelector('[data-color="danger"]')).not.toBeNull();
  });

  test("renders Error without claiming the program is gone when inspection rejects", async () => {
    const engine = makeEngine("engine-capability-denied");
    mocks.fileExists.mockRejectedValue(new Error("denied"));
    await render(engine);

    expect(mocks.fileExists).toHaveBeenCalledWith(engine.handle.id);
    expect(mocks.fileExists).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain("Stockfish (Error)");
    expect(host.textContent).not.toContain("(program gone)");
    expect(host.querySelector('[data-color="danger"]')).not.toBeNull();
  });
});

async function renderFailedSettings(
  id: string,
  extra: { engineProgramUnavailable?: true; engineResource?: object } = {},
) {
  atomEngines = [makeEngine(id)];
  mocks.getEngineConfig.mockRejectedValue({
    tag: "backend-error",
    category: "conflict",
    message: "Conflict: own text",
    ...extra,
  });
  await renderSettings();
  return [...host.querySelectorAll<HTMLButtonElement>("button")].filter(
    (button) => button.textContent === "Engines.Upgrade.Title",
  );
}

test("a settings page whose program is gone says so and offers another program", async () => {
  const offers = await renderFailedSettings("engine-program-gone", {
    engineProgramUnavailable: true,
  });
  expect(host.textContent).toContain("(program gone)");
  expect(host.textContent).not.toContain("own text");
  // One beside the sentence, one in the page's row of actions.
  expect(offers).toHaveLength(2);
});

test("an attached file that keeps the engine from starting has its own sentence", async () => {
  const offers = await renderFailedSettings("engine-resource-gone", {
    engineResource: { option: "SyzygyPath", displayName: "syzygy" },
  });
  expect(host.textContent).toContain("Engines.Attachment.Failure");
  expect(offers).toHaveLength(1);
});

test("another settings failure keeps its own text", async () => {
  const offers = await renderFailedSettings("engine-other-failure");
  expect(host.textContent).toContain("Conflict: own text");
  expect(host.textContent).not.toContain("(program gone)");
  expect(offers).toHaveLength(1);
});

test("the engine's default limit says it applies in the analysis panel", async () => {
  atomEngines = [makeEngine("engine-go-help")];
  await renderSettings();
  expect(host.querySelector('[data-testid="go-help"]')?.textContent).toBe(
    "GoMode.Help.EngineDefault GoMode.Help.Analysis.Infinite",
  );
  atomEngines = [{ ...makeEngine("engine-go-help"), go: { t: "Nodes", c: 1000 } }];
  await act(async () => renderSettingsPage());
  expect(host.querySelector('[data-testid="go-help"]')?.textContent).toBe(
    "GoMode.Help.EngineDefault GoMode.Help.Analysis.Nodes",
  );
});

test("combo settings render their catalogue label, description and raw UCI name", async () => {
  atomEngines = [makeEngine("engine-combo-presentation")];
  mocks.getEngineConfig.mockResolvedValue({
    name: "Stockfish",
    options: [
      { type: "combo", value: { name: "NumaPolicy", default: "auto", var: ["auto", "none"] } },
    ],
  });
  await renderSettings();
  await expandExpert();

  const field = host.querySelector<HTMLSelectElement>(
    'select[aria-label="Processor memory policy"]',
  );
  expect(field).not.toBeNull();
  expect(field!.parentElement?.textContent).toContain("Processor memory policy");
  expect(field!.parentElement?.textContent).toContain(
    "How threads are spread across processors on machines with several CPUs. Keep “auto”.",
  );
  expect(field!.parentElement?.textContent).toContain("NumaPolicy");
});

function changeField(field: HTMLInputElement | HTMLSelectElement, value: string) {
  const prototype =
    field instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(field, value);
  field.dispatchEvent(
    new Event(field instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }),
  );
}

test("clearing a spin field or deselecting a combo never saves an empty option value", async () => {
  const engine = makeEngine("engine-cleared-options");
  engine.settings = [
    { type: "string", name: "MultiPV", value: "1" },
    { type: "string", name: "Threads", value: "1" },
    { type: "string", name: "Hash", value: "64" },
    { type: "string", name: "Unknown Option", value: "5" },
    { type: "string", name: "NumaPolicy", value: "none" },
  ];
  atomEngines = [engine];
  mocks.getEngineConfig.mockResolvedValue({
    name: "Stockfish",
    options: [
      { type: "spin", value: { name: "Threads", default: 1, min: 1, max: 32 } },
      { type: "spin", value: { name: "Hash", default: 16, min: 1, max: 1024 } },
      { type: "spin", value: { name: "MultiPV", default: 1, min: 1, max: 256 } },
      { type: "spin", value: { name: "Unknown Option", default: 7, min: 0, max: 10 } },
      { type: "combo", value: { name: "NumaPolicy", default: "auto", var: ["auto", "none"] } },
    ],
  });
  await renderSettings();
  await expandExpert();
  // UCI spin values are integers, and Mantine's deselect would report null for a combo.
  expect(mocks.widgetProps.get("Memory (MB)")).toEqual({ allowDecimal: false });
  expect(mocks.widgetProps.get("Processor memory policy")).toEqual({ allowDeselect: false });

  await act(async () => changeField(optionInput("Memory (MB)")!, ""));
  await act(async () => changeField(optionInput("Unknown Option")!, ""));
  await act(async () => {
    changeField(
      host.querySelector<HTMLSelectElement>('select[aria-label="Processor memory policy"]')!,
      "",
    );
  });

  await vi.waitFor(() =>
    expect(atomEngines[0].settings?.some((option) => option.name === "NumaPolicy")).toBe(false),
  );
  // Cleared spins keep their last valid value; the deselected combo returns to its default.
  expect(atomEngines[0].settings).toEqual([
    { type: "string", name: "MultiPV", value: "1" },
    { type: "string", name: "Threads", value: "1" },
    { type: "string", name: "Hash", value: "64" },
    { type: "string", name: "Unknown Option", value: "5" },
  ]);
});

test("a cleared or out-of-range spin draft is held until blur and never saved", async () => {
  const engine = makeEngine("engine-spin-draft");
  engine.settings = [
    { type: "string", name: "MultiPV", value: "1" },
    { type: "string", name: "Threads", value: "1" },
    { type: "string", name: "Hash", value: "64" },
  ];
  atomEngines = [engine];
  mocks.getEngineConfig.mockResolvedValue({
    name: "Stockfish",
    options: [
      { type: "spin", value: { name: "Hash", default: 16, min: 1, max: 1024 } },
      { type: "spin", value: { name: "Unbounded", default: null, min: null, max: null } },
    ],
  });
  await renderSettings();
  await vi.waitFor(() => expect(optionInput("Memory (MB)")).not.toBeNull());
  const memory = optionInput("Memory (MB)")!;

  await act(async () => changeField(memory, ""));
  // The draft stays on screen while it is edited ...
  expect(memory.value).toBe("");
  await act(async () => {
    memory.focus();
    memory.blur();
  });
  // ... and blur shows the saved value again.
  expect(optionInput("Memory (MB)")!.value).toBe("64");

  await act(async () => changeField(optionInput("Memory (MB)")!, "5000"));
  expect(atomEngines[0].settings).toEqual(engine.settings);
  // A spin that omits its bounds gets none, rather than a 0..0 range the blur clamp would write.
  expect(mocks.spinBounds.get("Unbounded")).toEqual({ min: undefined, max: undefined });
  // A bounded spin hands its bounds to the input, whose blur clamp then saves an in-range value.
  expect(mocks.spinBounds.get("Memory (MB)")).toEqual({ min: 1, max: 1024 });
  // With no default and nothing stored it shows an empty field, not a 0 the clamp could raise.
  expect(optionInput("Unbounded")!.value).toBe("");
  await act(async () => changeField(optionInput("Memory (MB)")!, "0"));
  expect(atomEngines[0].settings).toEqual(engine.settings);
  // With no default, 0 is a real choice and is saved rather than treated as "the default".
  await act(async () => changeField(optionInput("Unbounded")!, "0"));
  await vi.waitFor(() =>
    expect(atomEngines[0].settings).toContainEqual({
      type: "string",
      name: "Unbounded",
      value: "0",
    }),
  );
});

test.each([false, true])(
  "settings defaults settle without Hash support (advertised settings already stored: %s)",
  async (alreadyStored) => {
    const engine = makeEngine(`engine-defaults-without-hash-${alreadyStored}`);
    engine.settings = alreadyStored
      ? [
          { type: "string", name: "Threads", value: "4" },
          { type: "string", name: "MultiPV", value: "3" },
        ]
      : [];
    atomEngines = [engine];
    mocks.getEngineConfig.mockResolvedValue({
      name: "Stockfish",
      options: [
        { type: "spin", value: { name: "Threads", default: 1, min: 1, max: 32 } },
        { type: "spin", value: { name: "MultiPV", default: 1, min: 1, max: 256 } },
      ],
    });

    await renderSettings();
    // Publish the mock atom's saved engine back into the effect on subsequent renders.
    for (let publication = 0; publication < 3; publication++) {
      await renderSettings();
    }

    expect(atomEngines[0].settings).toEqual(
      alreadyStored
        ? engine.settings
        : [
            { type: "string", name: "Threads", value: "1" },
            { type: "string", name: "MultiPV", value: "1" },
          ],
    );
    expect(setAtomEngines).toHaveBeenCalledTimes(alreadyStored ? 0 : 1);
  },
);

test("directory resource picker stores a real path option", async () => {
  const engine = makeEngine("engine-resource-directory");
  const selected = resource("tables", "directory");
  atomEngines = [engine];
  mocks.issueEngineResource.mockResolvedValue(selected);
  await renderSettings();
  await expandExpert();

  await act(async () => {
    resourceButton(ADD_TABLES)?.click();
    await vi.waitFor(() => expect(mocks.issueEngineResource).toHaveBeenCalledOnce());
  });

  expect(mocks.issueEngineResource).toHaveBeenCalledWith(true);
  expect(atomEngines[0].settings).toEqual(
    expect.arrayContaining([{ type: "resource", name: "SyzygyPath", resources: [selected] }]),
  );
});

test("file resource picker stores a replacement resource", async () => {
  const engine = makeEngine("engine-resource-file");
  const first = resource("eval-a", "file");
  const replacement = resource("eval-b", "file");
  atomEngines = [engine];
  mocks.issueEngineResource.mockResolvedValueOnce(first).mockResolvedValueOnce(replacement);
  await renderSettings();
  await expandExpert();

  await act(async () => {
    resourceButton("Common.Add: Evaluation network")?.click();
    await vi.waitFor(() => expect(mocks.issueEngineResource).toHaveBeenCalledOnce());
  });
  await act(async () => {
    renderSettingsPage();
    await Promise.resolve();
  });
  await act(async () => {
    resourceButton("Engines.Attachment.Replace: Evaluation network")?.click();
    await vi.waitFor(() => expect(mocks.issueEngineResource).toHaveBeenCalledTimes(2));
  });

  expect(mocks.issueEngineResource).toHaveBeenNthCalledWith(1, false);
  expect(mocks.issueEngineResource).toHaveBeenNthCalledWith(2, false);
  expect(atomEngines[0].settings).toEqual(
    expect.arrayContaining([{ type: "resource", name: "EvalFile", resources: [replacement] }]),
  );
});

test("path resource picker appends multiple directory handles", async () => {
  const engine = makeEngine("engine-resource-append");
  const first = resource("tables-a", "directory");
  const second = resource("tables-b", "directory");
  atomEngines = [engine];
  mocks.issueEngineResource.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
  await renderSettings();
  await expandExpert();

  await act(async () => {
    resourceButton(ADD_TABLES)?.click();
    await vi.waitFor(() => expect(mocks.issueEngineResource).toHaveBeenCalledOnce());
  });
  await act(async () => {
    renderSettingsPage();
    await Promise.resolve();
  });
  await act(async () => {
    resourceButton(ADD_TABLES)?.click();
    await vi.waitFor(() => expect(mocks.issueEngineResource).toHaveBeenCalledTimes(2));
  });

  expect(mocks.issueEngineResource).toHaveBeenNthCalledWith(1, true);
  expect(mocks.issueEngineResource).toHaveBeenNthCalledWith(2, true);
  expect(atomEngines[0].settings).toEqual(
    expect.arrayContaining([{ type: "resource", name: "SyzygyPath", resources: [first, second] }]),
  );
});

test("picking an attached folder again does not attach it twice", async () => {
  const tables = resource("tables", "directory");
  await renderAttached([{ type: "resource", name: "SyzygyPath", resources: [tables] }]);
  mocks.issueEngineResource.mockResolvedValue(tables);

  await act(async () => {
    resourceButton(ADD_TABLES)?.click();
    await vi.waitFor(() => expect(setAtomEngines).toHaveBeenCalled());
  });

  expect(atomEngines[0].settings).toContainEqual({
    type: "resource",
    name: "SyzygyPath",
    resources: [tables],
  });
});

test("an attached file is named and can be removed", async () => {
  await renderAttached([
    { type: "resource", name: "EvalFile", resources: [resource("own.nnue", "file")] },
  ]);
  expect(host.textContent).toContain("own.nnue");

  await act(async () => resourceButton("Common.Remove: own.nnue")!.click());

  expect(atomEngines[0].settings?.some((option) => option.name === "EvalFile")).toBe(false);
  expect(host.textContent).not.toContain("own.nnue");
});

test("of two folders with one name only the one that no longer opens is removed", async () => {
  const gone = { ...resource("gone", "directory"), displayName: "syzygy" };
  const live = { ...resource("live", "directory"), displayName: "syzygy" };
  mocks.engineResourceAvailable.mockImplementation(async ({ id }) => id.id === "live");
  await renderAttached([{ type: "resource", name: "SyzygyPath", resources: [gone, live] }]);
  const dead = "Common.Remove: syzygy (Engines.Attachment.Unavailable)";
  await vi.waitFor(() => expect(resourceButton(dead)).toBeDefined());

  await act(async () => resourceButton(dead)!.click());

  expect(atomEngines[0].settings).toContainEqual({
    type: "resource",
    name: "SyzygyPath",
    resources: [live],
  });
  expect(resourceButton("Common.Remove: syzygy")).toBeDefined();
});

test("a log file is offered only to remove one attached earlier", async () => {
  mocks.getEngineConfig.mockResolvedValue({
    name: "Stockfish",
    options: [
      { type: "string", value: { name: "Debug Log File", default: null } },
      { type: "string", value: { name: "EvalFile", default: null } },
    ],
  });
  await renderAttached([]);
  expect(host.textContent).not.toContain("Debug log file");
  await unmount();

  host.remove();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await renderAttached([
    { type: "resource", name: "Debug Log File", resources: [resource("uci.log", "file")] },
  ]);
  expect(resourceButton("Common.Remove: uci.log")).toBeDefined();
  expect(resourceButton("Engines.Attachment.Replace: Debug log file")).toBeUndefined();
});

test("resource picker errors and cancellation do not adopt handles", async () => {
  const engine = makeEngine("engine-resource-errors");
  atomEngines = [engine];
  mocks.issueEngineResource.mockRejectedValueOnce(new Error("permission denied"));
  await renderSettings();
  await expandExpert();

  await act(async () => {
    resourceButton(ADD_TABLES)?.click();
    await vi.waitFor(() => expect(mocks.notifyUnlessCancelled).toHaveBeenCalledOnce());
  });
  expect(atomEngines[0].settings).toEqual(
    expect.arrayContaining([
      { type: "string", name: "MultiPV", value: "1" },
      { type: "string", name: "Threads", value: "1" },
      { type: "string", name: "Hash", value: "16" },
    ]),
  );

  mocks.notifyUnlessCancelled.mockReset();
  mocks.issueEngineResource.mockRejectedValueOnce(new Error("Cancellation"));
  await act(async () => {
    resourceButton(ADD_TABLES)?.click();
    await Promise.resolve();
  });
  expect(mocks.notifyUnlessCancelled).not.toHaveBeenCalled();
  expect(atomEngines[0].settings).toEqual(
    expect.arrayContaining([
      { type: "string", name: "MultiPV", value: "1" },
      { type: "string", name: "Threads", value: "1" },
      { type: "string", name: "Hash", value: "16" },
    ]),
  );
});

test("stale directory resource picker result is abandoned after unmount", async () => {
  let resolveResource!: (value: ReturnType<typeof resource>) => void;
  atomEngines = [makeEngine("engine-resource-stale")];
  mocks.issueEngineResource.mockReturnValue(
    new Promise((resolve) => {
      resolveResource = resolve;
    }),
  );
  await renderSettings();
  await expandExpert();
  resourceButton(ADD_TABLES)?.click();
  await vi.waitFor(() => expect(mocks.issueEngineResource).toHaveBeenCalledOnce());

  await unmount();
  await act(async () => {
    resolveResource(resource("late-directory", "directory"));
    await vi.waitFor(() =>
      expect(mocks.reconcileEngineAttachments).toHaveBeenCalledWith(
        expect.objectContaining({ abandoned_ids: [{ id: "late-directory" }] }),
      ),
    );
  });
  expect(setAtomEngines).not.toHaveBeenCalled();
});

test("local removal retires by id and drops persisted state even when retirement fails", async () => {
  const engine = makeEngine("engine-capability-remove");
  const failure = new Error("retirement failed");
  atomEngines = [engine];
  mocks.retireEngine.mockRejectedValue(failure);

  await act(async () => renderSettingsPage());
  await act(async () => resourceButton("Common.Remove")!.click());
  await act(async () => {
    (host.querySelector('[data-testid="confirm-remove"]') as HTMLButtonElement).click();
    await Promise.resolve();
    await Promise.resolve();
  });

  expect(mocks.retireEngine).toHaveBeenCalledWith("engine-id");
  expect(atomEngines).toEqual([]);
  expect(mocks.notifyUnlessCancelled).toHaveBeenCalledWith("Error", failure);
});

test("local removal publishes the drop and finishes the save before retiring", async () => {
  const engine = makeEngine("engine-removal-order");
  atomEngines = [engine];
  await renderSettings();
  let finishSave!: () => void;
  let saveResolved = false;
  setAtomEngines.mockImplementationOnce(async (update) => {
    expect(mocks.navigate).toHaveBeenCalledWith({
      to: "/engines",
      search: { selected: undefined },
    });
    await publishEngines(update);
    await new Promise<void>((resolve) => {
      finishSave = resolve;
    });
    saveResolved = true;
    return { operationId: "save", key: "engines", saved: true, synchronized: true };
  });
  mocks.retireEngine.mockImplementation(async (id) => {
    expect(id).toBe(engine.id);
    expect(atomEngines.some((known) => known.id === id)).toBe(false);
    expect(saveResolved).toBe(true);
  });

  await act(async () => resourceButton("Common.Remove")!.click());
  await act(async () => {
    host.querySelector<HTMLButtonElement>('[data-testid="confirm-remove"]')!.click();
  });
  expect(atomEngines).toEqual([]);
  expect(mocks.retireEngine).not.toHaveBeenCalled();
  await act(async () => {
    finishSave();
    await expect(mocks.confirmRemoval.mock.results[0].value).resolves.toBeUndefined();
  });
  expect(mocks.retireEngine).toHaveBeenCalledExactlyOnceWith(engine.id);
  expect(mocks.notifyUnlessCancelled).not.toHaveBeenCalled();
  expect(host.querySelector('[data-testid="confirm-remove"]')).toBeNull();
});

test.each(["unsaved receipt", "unsynchronized receipt"])(
  "local removal still retires after an %s without rejecting",
  async (exit) => {
    const engine = makeEngine(`engine-removal-${exit}`);
    atomEngines = [engine];
    await renderSettings();
    setAtomEngines.mockImplementationOnce(async (update) => {
      await publishEngines(update);
      return {
        operationId: "save",
        key: "engines",
        saved: exit === "unsynchronized receipt",
        synchronized: false,
      };
    });
    await act(async () => resourceButton("Common.Remove")!.click());
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="confirm-remove"]')!.click();
      await expect(mocks.confirmRemoval.mock.results[0].value).resolves.toBeUndefined();
    });

    expect(mocks.retireEngine).toHaveBeenCalledExactlyOnceWith(engine.id);
    expect(atomEngines).toEqual([]);
    expect(mocks.notifyUnlessCancelled).not.toHaveBeenCalled();
    expect(host.querySelector('[data-testid="confirm-remove"]')).toBeNull();
  },
);

test.each(["rejected setter", "throwing setter"])(
  "local removal still retires after an %s without rejecting",
  async (exit) => {
    const engine = makeEngine(`engine-removal-${exit}`);
    const failure = new Error("save failed");
    atomEngines = [engine];
    await renderSettings();
    if (exit === "rejected setter") {
      setAtomEngines.mockRejectedValueOnce(failure);
    } else {
      setAtomEngines.mockImplementationOnce(() => {
        throw failure;
      });
    }
    await act(async () => resourceButton("Common.Remove")!.click());
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="confirm-remove"]')!.click();
      await expect(mocks.confirmRemoval.mock.results[0].value).resolves.toBeUndefined();
    });

    expect(mocks.retireEngine).toHaveBeenCalledExactlyOnceWith(engine.id);
    expect(atomEngines).toEqual([engine]);
    expect(mocks.notifyUnlessCancelled).toHaveBeenCalledExactlyOnceWith("Error", failure);
    expect(host.querySelector('[data-testid="confirm-remove"]')).toBeNull();
  },
);

test("a shifted local engine gets fresh settings with no active removal confirmation", async () => {
  const first = makeEngine("engine-removal-first");
  // Equal names and binary handles must still have independent application identities.
  const second = { ...first, id: "second-engine-id" };
  atomEngines = [first, second];
  let finishRetirement!: () => void;
  const retirement = new Promise<void>((resolve) => {
    finishRetirement = resolve;
  });
  mocks.retireEngine.mockReturnValue(retirement);
  await renderSettings();
  await act(async () => resourceButton("Common.Remove")!.click());
  expect(host.querySelector('[data-testid="confirm-remove"]')).not.toBeNull();
  await act(async () => {
    host.querySelector<HTMLButtonElement>('[data-testid="confirm-remove"]')!.click();
    await vi.waitFor(() => expect(mocks.retireEngine).toHaveBeenCalledOnce());
  });

  // Navigation is still pending: the route continues selecting index zero after publication.
  expect(mocks.selected).toBe(0);
  expect(resourceButton("Common.Remove")).toBeDefined();
  expect(host.querySelector('[data-testid="confirm-remove"]')).toBeNull();
  expect(atomEngines).toEqual([second]);
  expect(setAtomEngines).toHaveBeenCalledOnce();
  await act(async () => finishRetirement());
  expect(host.querySelector('[data-testid="confirm-remove"]')).toBeNull();
  expect(atomEngines).toEqual([second]);
  expect(mocks.retireEngine).toHaveBeenCalledExactlyOnceWith(first.id);
});

test("details picker abandons a result that resolves after unmount without persisting it", async () => {
  let resolveImage!: (value: { id: { id: string }; kind: "engineImage" }) => void;
  atomEngines = [makeEngine("engine-capability")];
  mocks.issueEngineImage.mockReturnValue(new Promise((resolve) => (resolveImage = resolve)));
  mocks.fileExists.mockResolvedValue(true);

  await act(async () => renderSettingsPage());
  host
    .querySelector<HTMLButtonElement>('button[aria-label="Engines.Settings.SelectImage"]')
    ?.click();
  await unmount();
  await act(async () => {
    resolveImage({ id: { id: "late-details-image" }, kind: "engineImage" });
    await vi.waitFor(() => expect(mocks.reconcileEngineAttachments).toHaveBeenCalledOnce());
  });

  expect(setAtomEngines).not.toHaveBeenCalled();
  expect(mocks.reconcileEngineAttachments).toHaveBeenCalledWith(
    expect.objectContaining({ abandoned_ids: [{ id: "late-details-image" }] }),
  );
});

test("queued details save rechecks closure after a prior update deletes its target", async () => {
  let releaseDelete!: () => void;
  let queue = Promise.resolve();
  atomEngines = [makeEngine("engine-capability")];
  mocks.issueEngineImage.mockResolvedValue({
    id: { id: "queued-details-image" },
    kind: "engineImage",
  });
  mocks.fileExists.mockResolvedValue(true);
  setAtomEngines.mockImplementation((update) => {
    const run = queue.then(async () => {
      await publishEngines(update);
      return { operationId: "save", key: "engines", saved: true, synchronized: true };
    });
    queue = run.then(() => undefined);
    return run;
  });

  const deletion = setAtomEngines(async () => {
    await new Promise<void>((resolve) => (releaseDelete = resolve));
    return [];
  });
  await act(async () => renderSettingsPage());
  host
    .querySelector<HTMLButtonElement>('button[aria-label="Engines.Settings.SelectImage"]')
    ?.click();
  await vi.waitFor(() => expect(mocks.issueEngineImage).toHaveBeenCalledOnce());
  await unmount();
  await vi.waitFor(() => expect(releaseDelete).toBeTypeOf("function"));
  releaseDelete();
  await deletion;
  await vi.waitFor(() =>
    expect(mocks.reconcileEngineAttachments).toHaveBeenCalledWith(
      expect.objectContaining({ abandoned_ids: [{ id: "queued-details-image" }] }),
    ),
  );

  expect(atomEngines).toEqual([]);
});

test("changing the selected engine closes the former immutable-owner draft", async () => {
  let resolveImage!: (value: { id: { id: string }; kind: "engineImage" }) => void;
  atomEngines = [
    makeEngine("first-binary"),
    { ...makeEngine("second-binary"), id: "second-engine", name: "Second" },
  ];
  mocks.issueEngineImage.mockReturnValue(new Promise((resolve) => (resolveImage = resolve)));
  mocks.fileExists.mockResolvedValue(true);
  await act(async () => renderSettingsPage());
  host
    .querySelector<HTMLButtonElement>('button[aria-label="Engines.Settings.SelectImage"]')
    ?.click();
  await vi.waitFor(() => expect(mocks.issueEngineImage).toHaveBeenCalledOnce());

  mocks.selected = 1;
  await act(async () => renderSettingsPage());
  await act(async () => {
    resolveImage({ id: { id: "former-owner-image" }, kind: "engineImage" });
    await vi.waitFor(() =>
      expect(mocks.reconcileEngineAttachments).toHaveBeenCalledWith(
        expect.objectContaining({ abandoned_ids: [{ id: "former-owner-image" }] }),
      ),
    );
  });
  expect(setAtomEngines).not.toHaveBeenCalled();
});

function strengthConfig(defaultLimit: boolean, withLimit = true) {
  return {
    name: "Stockfish",
    options: [
      { type: "spin", value: { name: "Threads", default: 1, min: 1, max: 32 } },
      { type: "spin", value: { name: "Hash", default: 16, min: 1, max: 1024 } },
      { type: "spin", value: { name: "MultiPV", default: 1, min: 1, max: 256 } },
      { type: "check", value: { name: "uci_showwdl", default: false } },
      { type: "spin", value: { name: "Unknown Option", default: 7, min: 0, max: 10 } },
      { type: "check", value: { name: "UCI_Chess960", default: false } },
      { type: "spin", value: { name: "uci_elo", default: 1500, min: 1000, max: 3000 } },
      ...(withLimit
        ? [{ type: "check", value: { name: "uci_limitstrength", default: defaultLimit } }]
        : []),
      { type: "button", value: { name: "Clear Hash" } },
    ],
  };
}

function optionInput(label: string) {
  return host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
}

test("a lowercase Chess960 option renders its checkbox disabled", async () => {
  atomEngines = [makeEngine("engine-lowercase-chess960")];
  mocks.getEngineConfig.mockResolvedValue({
    name: "Stockfish",
    options: [{ type: "check", value: { name: "uci_chess960", default: false } }],
  });
  await renderSettings();
  await expandExpert();

  const chess960 = optionInput("Chess960");
  expect(chess960).not.toBeNull();
  expect(chess960!.disabled).toBe(true);
});

test("essential and unknown settings stay visible, experts toggle and button options stay omitted", async () => {
  atomEngines = [makeEngine("engine-sections")];
  mocks.getEngineConfig.mockResolvedValue(strengthConfig(false));
  await renderSettings();
  for (const label of [
    "CPU threads",
    "Memory (MB)",
    "Number of lines",
    "Show win/draw/loss chances",
    "Unknown Option",
  ]) {
    expect(optionInput(label)).not.toBeNull();
  }
  expect(host.textContent).toContain(
    "How many processor cores the engine uses. More cores make analysis faster.",
  );
  expect(host.textContent).toContain("Threads");
  expect(optionInput("Chess960")).toBeNull();
  expect(optionInput("Limit strength to an Elo rating")).toBeNull();
  expect(host.textContent).not.toContain("Clear Hash");
  await expandExpert();
  expect(optionInput("Chess960")?.disabled).toBe(true);
  expect(optionInput("Limit strength to an Elo rating")).not.toBeNull();
  expect(optionInput("Target Elo")).toBeNull();
  const toggle = host.querySelector<HTMLButtonElement>('button[aria-expanded="true"]')!;
  expect(toggle.textContent).toBe("Expert settings (2)");
  await act(async () => toggle.click());
  expect(optionInput("Chess960")).toBeNull();
  expect(optionInput("Unknown Option")).not.toBeNull();
});

test.each([false, true])(
  "target Elo follows the current limit and preserves its saved value (initial: %s)",
  async (initial) => {
    const engine = makeEngine(`engine-strength-${initial}`);
    engine.settings!.push(
      { type: "string", name: "uci_elo", value: "1725" },
      { type: "string", name: "uci_limitstrength", value: String(initial) },
    );
    atomEngines = [engine];
    // Stored settings take precedence over the opposite reported default.
    mocks.getEngineConfig.mockResolvedValue(strengthConfig(!initial));
    await renderSettings();
    await expandExpert();
    const eloSetting = { type: "string", name: "uci_elo", value: "1725" };
    expect(optionInput("Target Elo")?.value ?? null).toBe(initial ? "1725" : null);
    for (const checked of [!initial, initial]) {
      await act(async () => {
        optionInput("Limit strength to an Elo rating")!.click();
        await Promise.resolve();
      });
      expect(optionInput("Target Elo")?.value ?? null).toBe(checked ? "1725" : null);
      expect(atomEngines[0].settings).toContainEqual(eloSetting);
    }
  },
);

test("target Elo renders directly after the strength limit checkbox when ticked", async () => {
  atomEngines = [makeEngine("engine-strength-dom-order")];
  mocks.getEngineConfig.mockResolvedValue(strengthConfig(false));
  await renderSettings();
  await expandExpert();
  const limit = optionInput("Limit strength to an Elo rating")!;
  await act(async () => {
    limit.click();
    await Promise.resolve();
  });

  expect(limit.checked).toBe(true);
  const elo = optionInput("Target Elo");
  expect(elo).not.toBeNull();
  expect(limit.closest("label")!.nextElementSibling).toBe(elo!.closest("label"));
});

test.each([false, true])("unstored strength limit uses its default (%s)", async (defaultLimit) => {
  atomEngines = [makeEngine(`engine-strength-default-${defaultLimit}`)];
  mocks.getEngineConfig.mockResolvedValue(strengthConfig(defaultLimit));
  await renderSettings();
  await expandExpert();
  expect(optionInput("Limit strength to an Elo rating")?.checked).toBe(defaultLimit);
  expect(optionInput("Target Elo")?.value ?? null).toBe(defaultLimit ? "1500" : null);
  expect(setAtomEngines).not.toHaveBeenCalled();
});

test("target Elo stays available if the engine has no strength limit option", async () => {
  atomEngines = [makeEngine("engine-no-strength-limit")];
  mocks.getEngineConfig.mockResolvedValue(strengthConfig(false, false));
  await renderSettings();
  // It is in force all the time, so it shows without opening the expert settings.
  expect(optionInput("Target Elo")?.value).toBe("1500");
  expect(host.textContent).toContain("The rating the engine plays at.");
  expect(host.textContent).not.toContain("while the limit is on");
  // Only UCI_Chess960 is left for experts.
  expect(host.textContent).toContain("Expert settings (1)");
  expect(setAtomEngines).not.toHaveBeenCalled();
});

test("no expert toggle appears for an engine with only essential or unknown options", async () => {
  atomEngines = [makeEngine("engine-essential-only")];
  mocks.getEngineConfig.mockResolvedValue({
    name: "Other engine",
    options: strengthConfig(false).options.slice(0, 5),
  });
  await renderSettings();
  expect(host.querySelector("button[aria-expanded]")).toBeNull();
  expect(optionInput("Unknown Option")).not.toBeNull();
});

test("names the cloud lines control with the settings caption", async () => {
  atomEngines = [{ type: "lichess", id: "cloud", name: "Cloud", url: "https://lichess.org" }];
  await act(async () => renderSettingsPage());

  expect(host.querySelector('[role="group"]')?.getAttribute("aria-label")).toBe(
    "Engines.Settings.NumOfLines",
  );
});
