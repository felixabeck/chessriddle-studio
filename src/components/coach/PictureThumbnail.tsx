import { UnstyledButton } from "@mantine/core";
import { AppModal } from "@/components/common/AppModal";
import classes from "./CoachPage.module.css";

/**
 * A picture shown small beside a board for comparison, which opens larger on click: the lesson
 * dialog's picture (Coach P1) and a picture of an imported document on the import's review
 * (plan 5c). The picture is a data URL held in memory; nothing of it is stored.
 */
export function PictureThumbnail({
  src,
  alt,
  showLargerLabel,
  open,
  onOpenChange,
  thumbnailTestId,
  largeTestId,
}: {
  src: string;
  alt: string;
  showLargerLabel: string;
  /** Whether the larger view is open; the holder decides, so it can close it with the picture. */
  open: boolean;
  onOpenChange: (open: boolean) => void;
  thumbnailTestId: string;
  largeTestId: string;
}) {
  return (
    <>
      <UnstyledButton
        className={classes.notebookDialogPictureThumb}
        onClick={() => onOpenChange(true)}
        aria-label={showLargerLabel}
        data-testid={thumbnailTestId}
      >
        <img src={src} alt={alt} />
      </UnstyledButton>
      {/* Mounted while closed: Mantine records the focused thumbnail when `opened` turns true and
          returns focus to it when it turns false, which a modal mounted already open never does. */}
      <AppModal opened={open} onClose={() => onOpenChange(false)} title={alt} size="xl" centered>
        <img
          src={src}
          alt={alt}
          className={classes.notebookDialogPictureLarge}
          data-testid={largeTestId}
        />
      </AppModal>
    </>
  );
}
