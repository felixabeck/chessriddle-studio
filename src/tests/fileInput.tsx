/** Test double of FileInput for dialogs whose test only needs to choose a file. */
export function ChooseFileButton({
  onClick,
  disabled,
}: {
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button type="button" data-testid="choose-file" disabled={disabled} onClick={onClick}>
      Choose file
    </button>
  );
}
