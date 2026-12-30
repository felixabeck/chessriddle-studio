import {
  Button,
  FileButton,
  Group,
  SegmentedControl,
  Stack,
  Text,
  Textarea,
  TextInput,
} from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { Camera, ImagePlus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import type { FeedbackOutcome, FeedbackType } from "@/bindings";
import AppModal from "@/components/common/AppModal";
import { EmojiLabel } from "@/components/common/Emoji";
import ExternalLink from "@/components/common/ExternalLink";
import { emojiOf } from "@/components/common/iconCatalog";
import { IconAction } from "@/components/common/IconAction";
import { PictureThumbnail } from "@/components/coach/PictureThumbnail";
import { useDiscardGuard, useFilledDraft } from "@/components/common/useDiscardGuard";
import { wrappingButton } from "@/components/common/wrappingButton";
import classes from "./FeedbackModal.module.css";
import { FEEDBACK_MAX_MESSAGE, FEEDBACK_MIN_MESSAGE } from "./openFeedbackContext";
import { normalizeError } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import { charCount } from "@/utils/coach/charCount";

const FEEDBACK_MIN_EMAIL = 3;
const FEEDBACK_MAX_EMAIL = 254;
// Mirrors MAX_EMAIL_LOCAL_PART_CHARS in src-tauri/src/feedback.rs.
const FEEDBACK_MAX_EMAIL_LOCAL_PART = 64;
const EMAIL_ALLOWED_CHARS = /^[\x21-\x7e]+$/;
const PRIVACY_URL = "https://chessriddle.com/privacy";
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_CAPTURE_PIXEL_RATIO = 2;
const FALLBACK_CAPTURE_PIXEL_RATIO = 1;
const ACCEPTED_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
// Matches Rust str::trim (Unicode White_Space), which the native feedback validation applies.
const NATIVE_TRIM = /^\p{White_Space}+|\p{White_Space}+$/gu;

export type FeedbackModalProps = {
  opened: boolean;
  onClose: () => void;
  initialType?: FeedbackType;
  initialMessage?: string;
};

function trimLikeNative(value: string): string {
  return value.replace(NATIVE_TRIM, "");
}

function payloadFingerprint(
  type: FeedbackType,
  message: string,
  email: string,
  attachmentId: number,
): string {
  return JSON.stringify({
    type,
    message: trimLikeNative(message),
    email: trimLikeNative(email) || null,
    attachmentId,
  });
}

// Mirrors email_plausible in src-tauri/src/feedback.rs, which is authoritative.
function isPlausibleEmail(email: string): boolean {
  if (email.length < FEEDBACK_MIN_EMAIL || email.length > FEEDBACK_MAX_EMAIL) return false;
  if (!EMAIL_ALLOWED_CHARS.test(email)) return false;
  const at = email.indexOf("@");
  if (at === -1) return false;
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  if (
    local.length === 0 ||
    local.length > FEEDBACK_MAX_EMAIL_LOCAL_PART ||
    domain.length === 0 ||
    !domain.includes(".")
  )
    return false;
  if (
    local.startsWith(".") ||
    local.endsWith(".") ||
    domain.startsWith(".") ||
    domain.endsWith(".")
  )
    return false;
  return true;
}

function outcomeMessage(
  outcome: Exclude<FeedbackOutcome, "sent">,
  t: (key: string) => string,
): string {
  switch (outcome) {
    case "inProgress":
      return t("Feedback.Error.InProgress");
    case "keyMismatch":
      return t("Feedback.Error.KeyMismatch");
    case "invalidInput":
      return t("Feedback.Error.InvalidInput");
    case "invalidImage":
      return t("Feedback.Error.InvalidImage");
    case "rateLimited":
      return t("Feedback.Error.RateLimited");
    case "deliveryFailed":
      return t("Feedback.Error.DeliveryFailed");
    case "serviceUnavailable":
      return t("Feedback.Error.ServiceUnavailable");
  }
}

function transportMessage(error: unknown, t: (key: string) => string): string {
  const normalized = normalizeError(error);
  if (normalized.category === "cancelled") return "";
  if (normalized.category === "validation") return t("Feedback.Error.InvalidInput");
  if (normalized.category === "network") return t("Feedback.Error.Network");
  return t("Feedback.Error.DeliveryFailed");
}

function estimatedDataUrlBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(",");
  const payload = comma === -1 ? "" : dataUrl.slice(comma + 1);
  const padding = payload.endsWith("==") ? 2 : payload.endsWith("=") ? 1 : 0;
  return (payload.length * 3) / 4 - padding;
}

// Marks the root of this dialog, which holds its backdrop too, so a screenshot shows the page
// without both.
const FEEDBACK_DIALOG_ATTRIBUTE = "data-feedback-dialog";

function captureFilter(node: HTMLElement): boolean {
  if (!(node instanceof Element)) return true;
  if (node.hasAttribute(FEEDBACK_DIALOG_ATTRIBUTE)) return false;
  if (node.classList.contains("mantine-Notifications-root")) return false;
  return true;
}

export default function FeedbackModal({
  opened,
  onClose,
  initialType,
  initialMessage,
}: FeedbackModalProps) {
  const { t } = useTranslation();
  const [feedbackType, setFeedbackType] = useState<FeedbackType>(initialType ?? "bug");
  const [message, setMessage] = useState(initialMessage ?? "");
  const [email, setEmail] = useState("");
  const [image, setImage] = useState<string | null>(null);
  const [imageEnlarged, setImageEnlarged] = useState(false);
  const [attachmentId, setAttachmentId] = useState(0);
  const [pending, setPending] = useState(false);
  const [attaching, setAttaching] = useState(false);
  const [error, setError] = useState("");
  const keyRef = useRef<string | null>(null);
  const lastPayloadRef = useRef<string | null>(null);
  const submitGeneration = useRef(0);
  const attachmentGeneration = useRef(0);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      submitGeneration.current += 1;
      attachmentGeneration.current += 1;
    };
  }, []);

  const trimmedMessage = trimLikeNative(message);
  const trimmedEmail = trimLikeNative(email);
  const messageLength = charCount(trimmedMessage);
  const emailError =
    trimmedEmail.length > 0 && !isPlausibleEmail(trimmedEmail) ? t("Feedback.EmailInvalid") : "";
  const canSubmit =
    messageLength >= FEEDBACK_MIN_MESSAGE &&
    messageLength <= FEEDBACK_MAX_MESSAGE &&
    emailError === "";

  const { changed, markFilled } = useFilledDraft(
    JSON.stringify([feedbackType, message, email, image !== null]),
  );
  const { requestClose, question } = useDiscardGuard({
    opened,
    changed,
    onClose: () => {
      resetForm();
      onClose();
    },
    testId: "feedback-discard",
  });

  function resetForm() {
    attachmentGeneration.current += 1;
    keyRef.current = null;
    lastPayloadRef.current = null;
    setFeedbackType("bug");
    setMessage("");
    setEmail("");
    setImage(null);
    setImageEnlarged(false);
    setAttachmentId(0);
    setPending(false);
    setAttaching(false);
    setError("");
    markFilled();
  }

  function setAttachment(nextImage: string | null) {
    setImage(nextImage);
    setAttachmentId((id) => id + 1);
    setError("");
  }

  function removeImage() {
    attachmentGeneration.current += 1;
    setAttaching(false);
    setImageEnlarged(false);
    setAttachment(null);
  }

  function captureOptions(pixelRatio: number) {
    return {
      pixelRatio,
      cacheBust: true,
      filter: captureFilter,
    };
  }

  async function captureScreenshot() {
    const generation = ++attachmentGeneration.current;
    setAttaching(true);
    setError("");
    try {
      const { toPng } = await import("html-to-image");
      const capture = (pixelRatio: number) => toPng(document.body, captureOptions(pixelRatio));
      let dataUrl = await capture(Math.min(window.devicePixelRatio, MAX_CAPTURE_PIXEL_RATIO));
      if (!mounted.current || generation !== attachmentGeneration.current) return;
      if (estimatedDataUrlBytes(dataUrl) > MAX_IMAGE_BYTES) {
        dataUrl = await capture(FALLBACK_CAPTURE_PIXEL_RATIO);
        if (!mounted.current || generation !== attachmentGeneration.current) return;
        if (estimatedDataUrlBytes(dataUrl) > MAX_IMAGE_BYTES) {
          setError(t("Feedback.Error.ImageTooLarge"));
          return;
        }
      }
      setAttachment(dataUrl);
    } catch {
      if (!mounted.current || generation !== attachmentGeneration.current) return;
      setError(t("Feedback.Error.ScreenshotFailed"));
    } finally {
      if (mounted.current && generation === attachmentGeneration.current) setAttaching(false);
    }
  }

  function acceptImageFile(file: File) {
    if (!(ACCEPTED_IMAGE_TYPES as readonly string[]).includes(file.type)) {
      attachmentGeneration.current += 1;
      setAttaching(false);
      setError(t("Feedback.Error.ImageType"));
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      attachmentGeneration.current += 1;
      setAttaching(false);
      setError(t("Feedback.Error.ImageTooLarge"));
      return;
    }
    const generation = ++attachmentGeneration.current;
    setAttaching(true);
    setError("");
    const reader = new FileReader();
    const finishIfCurrent = (apply: () => void) => {
      if (!mounted.current || generation !== attachmentGeneration.current) return;
      apply();
    };
    reader.onload = () => {
      finishIfCurrent(() => {
        if (typeof reader.result !== "string") {
          setError(t("Feedback.Error.ImageReadFailed"));
          setAttaching(false);
          return;
        }
        setAttachment(reader.result);
        setAttaching(false);
      });
    };
    reader.onerror = () => {
      finishIfCurrent(() => {
        setError(t("Feedback.Error.ImageReadFailed"));
        setAttaching(false);
      });
    };
    reader.onabort = () => {
      finishIfCurrent(() => {
        setError(t("Feedback.Error.ImageReadFailed"));
        setAttaching(false);
      });
    };
    reader.readAsDataURL(file);
  }

  function idempotencyKeyFor(fingerprint: string): string {
    if (lastPayloadRef.current !== fingerprint || keyRef.current === null) {
      keyRef.current = crypto.randomUUID();
      lastPayloadRef.current = fingerprint;
    }
    return keyRef.current;
  }

  async function submit() {
    if (pending || attaching || !canSubmit) return;
    const fingerprint = payloadFingerprint(feedbackType, message, email, attachmentId);
    const idempotencyKey = idempotencyKeyFor(fingerprint);
    const generation = ++submitGeneration.current;
    setPending(true);
    setError("");
    try {
      const outcome = await tauri.submitFeedback(
        feedbackType,
        trimmedMessage,
        trimmedEmail.length > 0 ? trimmedEmail : null,
        idempotencyKey,
        image,
      );
      if (!mounted.current || generation !== submitGeneration.current) return;
      if (outcome === "sent") {
        notifications.show({ color: "success", message: t("Feedback.Success") });
        resetForm();
        onClose();
        return;
      }
      if (outcome === "keyMismatch") {
        keyRef.current = null;
      }
      setError(outcomeMessage(outcome, t));
    } catch (cause) {
      if (!mounted.current || generation !== submitGeneration.current) return;
      const mapped = transportMessage(cause, t);
      if (mapped) setError(mapped);
    } finally {
      if (mounted.current && generation === submitGeneration.current) setPending(false);
    }
  }

  return (
    <>
      <AppModal
        opened={opened}
        onClose={requestClose}
        pending={pending}
        title={t("Feedback.Title")}
        classNames={{ title: classes.title }}
        {...{ [FEEDBACK_DIALOG_ATTRIBUTE]: true }}
      >
        <form
          className={classes.form}
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <Stack>
            <div>
              <Text size="sm" fw={500} mb={4}>
                {t("Feedback.Type")}
              </Text>
              <SegmentedControl
                fullWidth
                className={classes.typeControl}
                value={feedbackType}
                onChange={(value) => setFeedbackType(value as FeedbackType)}
                data={[
                  {
                    value: "bug",
                    label: <EmojiLabel glyph={emojiOf("bug")} label={t("Feedback.Type.Bug")} />,
                  },
                  {
                    value: "suggestion",
                    label: (
                      <EmojiLabel
                        glyph={emojiOf("suggestion")}
                        label={t("Feedback.Type.Suggestion")}
                      />
                    ),
                  },
                  {
                    value: "praise",
                    label: (
                      <EmojiLabel glyph={emojiOf("praise")} label={t("Feedback.Type.Praise")} />
                    ),
                  },
                  {
                    value: "other",
                    label: (
                      <EmojiLabel
                        glyph={emojiOf("otherFeedback")}
                        label={t("Feedback.Type.Other")}
                      />
                    ),
                  },
                ]}
                disabled={pending}
              />
            </div>
            <Textarea
              label={t("Feedback.Message")}
              description={t("Feedback.MessageHint", {
                length: messageLength,
                max: FEEDBACK_MAX_MESSAGE,
                min: FEEDBACK_MIN_MESSAGE,
              })}
              autosize
              minRows={4}
              value={message}
              onChange={(event) => setMessage(event.currentTarget.value)}
              disabled={pending}
              data-autofocus
            />
            <TextInput
              label={t("Feedback.Email")}
              description={t("Feedback.EmailNote")}
              value={email}
              onChange={(event) => setEmail(event.currentTarget.value)}
              error={emailError || undefined}
              disabled={pending}
              autoComplete="email"
              inputMode="email"
            />
            <div>
              <Text size="sm" fw={500} mb={4}>
                {t("Feedback.Image")}
              </Text>
              <Group>
                <Button
                  type="button"
                  variant="default"
                  leftSection={<Camera size="1rem" />}
                  onClick={() => void captureScreenshot()}
                  disabled={pending}
                  styles={wrappingButton}
                >
                  {t("Feedback.TakeScreenshot")}
                </Button>
                <FileButton
                  onChange={(file) => {
                    if (file) acceptImageFile(file);
                  }}
                  accept={ACCEPTED_IMAGE_TYPES.join(",")}
                  disabled={pending}
                >
                  {(props) => (
                    <Button
                      type="button"
                      variant="default"
                      leftSection={<ImagePlus size="1rem" />}
                      disabled={pending}
                      styles={wrappingButton}
                      {...props}
                    >
                      {t("Feedback.ChooseImage")}
                    </Button>
                  )}
                </FileButton>
              </Group>
              {image && (
                <div
                  style={{
                    position: "relative",
                    display: "inline-block",
                    maxWidth: "100%",
                    marginTop: 8,
                  }}
                >
                  <PictureThumbnail
                    src={image}
                    alt={t("Feedback.ImagePreview")}
                    showLargerLabel={t("Coach.Notebook.Picture.ShowLarger")}
                    open={imageEnlarged}
                    onOpenChange={setImageEnlarged}
                    thumbnailTestId="feedback-image"
                    largeTestId="feedback-image-large"
                    className={classes.imagePreview}
                  />
                  <IconAction
                    label={t("Feedback.RemoveImage")}
                    color="danger"
                    variant="filled"
                    size="sm"
                    disabled={pending}
                    onClick={removeImage}
                    style={{ position: "absolute", top: -8, right: -8 }}
                  >
                    <X size="1rem" />
                  </IconAction>
                </div>
              )}
            </div>
            <Text size="sm" c="dimmed">
              {t("Feedback.MetadataNote")}
            </Text>
            <Text size="sm">
              <Trans
                i18nKey="Feedback.Privacy"
                components={{
                  privacy: <ExternalLink href={PRIVACY_URL} />,
                }}
              />
            </Text>
            {error && (
              <Text c="danger" role="alert">
                {error}
              </Text>
            )}
            <Group justify="right">
              <Button
                type="submit"
                loading={pending}
                disabled={!canSubmit || attaching}
                styles={wrappingButton}
              >
                {t("Feedback.Submit")}
              </Button>
            </Group>
          </Stack>
        </form>
      </AppModal>
      {question}
    </>
  );
}
