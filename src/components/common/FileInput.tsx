import { Input, type InputWrapperProps, Text } from "@mantine/core";
import { useId } from "react";

/** A labelled button that opens a file picker and shows the chosen file. */
function FileInput({
  label,
  description,
  filename,
  placeholder,
  onClick,
  withAsterisk,
  disabled,
  ...props
}: {
  label: string;
  description?: string;
  filename: string | null;
  /** Shown dimmed while no file is chosen. */
  placeholder?: string;
  onClick: () => void;
  withAsterisk?: boolean;
  disabled?: boolean;
} & Omit<InputWrapperProps, "children" | "id" | "labelProps">) {
  const id = useId();
  const labelId = `${id}-label`;
  const filenameId = `${id}-filename`;
  return (
    <Input.Wrapper
      withAsterisk={withAsterisk}
      label={label}
      description={description}
      {...props}
      id={id}
      labelProps={{ id: labelId }}
    >
      <Input
        component="button"
        type="button"
        onClick={onClick}
        disabled={disabled}
        // The label alone would replace the button's content as its name and hide the chosen file.
        aria-labelledby={`${labelId} ${filenameId}`}
      >
        <Text size="sm" lineClamp={1} id={filenameId} c={filename ? undefined : "dimmed"}>
          {filename || placeholder}
        </Text>
      </Input>
    </Input.Wrapper>
  );
}

export default FileInput;
