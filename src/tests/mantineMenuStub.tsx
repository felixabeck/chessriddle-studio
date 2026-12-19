import type { ButtonHTMLAttributes, ReactNode } from "react";

type ItemProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  leftSection?: ReactNode;
  rightSection?: ReactNode;
  renderRoot?: unknown;
};

const children = ({ children }: { children?: ReactNode }) => <>{children}</>;

/** Mantine's Menu for suites that stub the library: always open, its items plain buttons. */
export const MenuStub = Object.assign(children, {
  Target: children,
  Dropdown: children,
  Label: children,
  Divider: () => null,
  Item: ({
    children,
    leftSection: _leftSection,
    rightSection: _rightSection,
    renderRoot: _renderRoot,
    ...props
  }: ItemProps) => (
    <button type="button" {...props}>
      {children}
    </button>
  ),
});
