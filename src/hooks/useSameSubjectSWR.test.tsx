import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, expect, test } from "vitest";
import { useSameSubjectSWR } from "./useSameSubjectSWR";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

type Answer = { resolve: (answer: string) => void; reject: (cause: Error) => void };

let container: HTMLDivElement;
let root: Root;
let answers: Record<string, Answer>;
let shown: ReturnType<typeof useSameSubjectSWR>;

function Probe({ subject, revision }: { subject: string; revision: number | null }) {
  shown = useSameSubjectSWR(
    revision === null ? null : (["read", subject, revision] as const),
    subject,
    ([, about, version]) =>
      new Promise<string>((resolve, reject) => {
        answers[`${about}${version}`] = { resolve, reject };
      }),
    { shouldRetryOnError: false },
  );
  return null;
}

const cache = new Map();
const show = (subject: string, revision: number | null) =>
  act(async () =>
    root.render(
      <SWRConfig value={{ provider: () => cache }}>
        <Probe subject={subject} revision={revision} />
      </SWRConfig>,
    ),
  );

beforeEach(() => {
  cache.clear();
  answers = {};
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
});

test("keeps the answer while the same subject is read again", async () => {
  await show("a", 1);
  expect(shown).toMatchObject({ data: undefined, isLoading: true });
  await act(async () => answers.a1.resolve("one"));
  expect(shown).toMatchObject({ data: "one", isLoading: false });

  // The revision is unknown for a moment, then the changed content is read.
  await show("a", null);
  expect(shown.data).toBe("one");
  await show("a", 2);
  expect(shown).toMatchObject({ data: "one", isLoading: true });
  await act(async () => answers.a2.resolve("two"));
  expect(shown).toMatchObject({ data: "two", isLoading: false });
});

test("never returns the answer about another subject", async () => {
  await show("a", 1);
  await act(async () => answers.a1.resolve("one"));
  await show("b", 1);
  expect(shown).toMatchObject({ data: undefined, isLoading: true });
  await act(async () => answers.b1.resolve("other"));
  expect(shown.data).toBe("other");
});

test("reports a failed read beside the answer before it", async () => {
  await show("a", 1);
  await act(async () => answers.a1.resolve("one"));
  await show("a", 2);
  await act(async () => answers.a2.reject(new Error("database is locked")));
  expect(shown).toMatchObject({
    data: "one",
    isLoading: false,
    error: { message: "database is locked" },
  });
});
