import { UnstyledButton } from "@mantine/core";
import { AppModal } from "@/components/common/AppModal";
import classes from "./PictureThumbnail.module.css";

/**
 * A picture shown small beside a board for comparison, which opens larger on click: a lesson's
 * picture in the lesson dialog and on its card, and a picture of an imported document on the
 * import's review (plan 5c), and the pictures of a Coach or Assistant question. The picture is a
 * data URL held by the caller.
 */
export function PictureThumbnail({
  src,
  alt,
  showLargerLabel,
  open,
  onOpenChange,
  thumbnailTestId,
  largeTestId,
  className = classes.thumb,
}: {
  src: string;
  alt: string;
  showLargerLabel: string;
  /** Whether the larger view is open; the holder decides, so it can close it with the picture. */
  open: boolean;
  onOpenChange: (open: boolean) => void;
  thumbnailTestId: string;
  largeTestId: string;
  /** The thumbnail's frame and size; the lesson dialog's by default. */
  className?: string;
}) {
  return (
    <>
      <UnstyledButton
        className={className}
        onClick={() => onOpenChange(true)}
        aria-label={showLargerLabel}
        data-testid={thumbnailTestId}
      >
        <img src={src} alt={alt} />
      </UnstyledButton>
      {/* Mounted while closed: Mantine records the focused thumbnail when `opened` turns true and
          returns focus to it when it turns false, which a modal mounted already open never does. */}
      <AppModal opened={open} onClose={() => onOpenChange(false)} title={alt} size="xl" centered>
        <img src={src} alt={alt} className={classes.large} data-testid={largeTestId} />
      </AppModal>
    </>
  );
}
