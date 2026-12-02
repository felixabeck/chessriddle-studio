import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

const modal = vi.hoisted(() => ({ props: [] as Record<string, unknown>[] }));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@/components/common/AppModal", () => ({
  default: (props: Record<string, unknown> & { children: ReactNode }) => {
    modal.props.push(props);
    return <div role="dialog">{props.children}</div>;
  },
}));

vi.mock("@mantine/core", () => ({
  Button: ({ children }: { children: ReactNode }) => <button type="button">{children}</button>,
  Group: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Stack: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Text: ({ children }: { children: ReactNode }) => <p>{children}</p>,
}));

import { AiNoticeModal } from "./AiNoticeModal";

describe("AiNoticeModal (step 8, R5.1)", () => {
  test("a text body is one paragraph in a dialog of the default size, as every other caller has it", () => {
    modal.props.length = 0;
    const html = renderToStaticMarkup(
      <AiNoticeModal
        title="Notice"
        body="Only the picture is sent."
        acceptLabel="Send"
        onCancel={() => {}}
        onAccept={() => {}}
      />,
    );
    expect(html).toContain("<p>Only the picture is sent.</p>");
    expect(modal.props[0].size).toBeUndefined();
  });

  test("structured content is rendered as given, in the size the caller asks for", () => {
    modal.props.length = 0;
    const html = renderToStaticMarkup(
      <AiNoticeModal
        title="Notice"
        size="lg"
        body={
          <section data-testid="sections">
            <h3>With every question</h3>
          </section>
        }
        acceptLabel="Turn on"
        onCancel={() => {}}
        onAccept={() => {}}
      />,
    );
    expect(html).toContain(
      '<section data-testid="sections"><h3>With every question</h3></section>',
    );
    expect(html).not.toContain("<p><section");
    expect(modal.props[0].size).toBe("lg");
  });
});
