import { Alert, Button, Card, Group, Loader, Stack, Text, Textarea, Title } from "@mantine/core";
import { AlertCircle } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { NotebookError, PlayerProfile, ProfileField } from "@/bindings";
import { notebookErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import { MAX_QUESTION_CHARS } from "@/state/coach";
import { charCount } from "@/utils/coach/charCount";
import classes from "./CoachPage.module.css";
import { isNotebookStoreFatalError, type NotebookStoreFatalState } from "./coachPageState";
import { formatNotebookErrorMessage } from "./NotebookEntryDialog";
import { NotebookStoreFatalCard } from "./NotebookStoreFatalCard";

/** Most characters of one short field, as the native store allows (`MAX_PROFILE_FIELD_CHARS`). */
export const PROFILE_FIELD_MAX_CHARS = 600;

/** Every field, the background first, in the order the Coach page and the briefing show them. */
export const PROFILE_FIELDS: readonly ProfileField[] = [
  "background",
  "style",
  "mentalGame",
  "timeManagement",
  "strengths",
  "weaknesses",
  "other",
];

/** The translated label of a profile field, on the Profile section and in the Coach's change lines. */
export function useProfileFieldLabel() {
  const { t } = useTranslation();
  return (field: ProfileField): string => {
    switch (field) {
      case "style":
        return t("Coach.Profile.Field.Style");
      case "mentalGame":
        return t("Coach.Profile.Field.MentalGame");
      case "timeManagement":
        return t("Coach.Profile.Field.TimeManagement");
      case "strengths":
        return t("Coach.Profile.Field.Strengths");
      case "weaknesses":
        return t("Coach.Profile.Field.Weaknesses");
      case "other":
        return t("Coach.Profile.Field.Other");
      case "background":
        return t("Coach.Profile.Field.Background");
    }
  };
}

/** Most characters `field` holds: the chess background takes the question limit. */
function profileFieldMaxChars(field: ProfileField): number {
  return field === "background" ? MAX_QUESTION_CHARS : PROFILE_FIELD_MAX_CHARS;
}

/** The field's length as the native store counts it: characters (code points) of the trimmed text. */
function trimmedLength(text: string): number {
  return charCount(text.trim());
}

type Texts = Record<ProfileField, string>;

/** `current` with `field` as `next` holds it: a save answers for its own field only. */
function withField(
  current: PlayerProfile,
  next: PlayerProfile,
  field: ProfileField,
): PlayerProfile {
  const value = next.fields.find((item) => item.field === field);
  const fields = current.fields.filter((item) => item.field !== field);
  if (value) fields.push(value);
  fields.sort((a, b) => PROFILE_FIELDS.indexOf(a.field) - PROFILE_FIELDS.indexOf(b.field));
  return { fields };
}

function textsOf(profile: PlayerProfile): Texts {
  const texts = Object.fromEntries(PROFILE_FIELDS.map((field) => [field, ""])) as Texts;
  for (const value of profile.fields) texts[value.field] = value.text;
  return texts;
}

/**
 * The player's profile in their own words (step 18, A): the chess background (step 19, E), which
 * the Coach saves from a long message with `save_background`, and six short fields it keeps current
 * with `update_profile`, all read with every question. Each field is saved when it loses focus;
 * a field over its limit is not saved and says so; `revision` reloads it after a Coach change.
 */
export function ProfileSection({ revision }: { revision?: number }) {
  const { t } = useTranslation();
  const label = useProfileFieldLabel();
  const [profile, setProfile] = useState<PlayerProfile | null>(null);
  const [drafts, setDrafts] = useState<Texts | null>(null);
  const [loadError, setLoadError] = useState<NotebookError | null>(null);
  const [saveError, setSaveError] = useState<NotebookError | null>(null);
  const [storeFatal, setStoreFatal] = useState<NotebookStoreFatalState | null>(null);
  const [savedField, setSavedField] = useState<ProfileField | null>(null);
  // The field whose save the store refused as invalid: its own error, not the section's.
  const [invalidField, setInvalidField] = useState<ProfileField | null>(null);
  const loadTokenRef = useRef(0);
  // One token per field: only the newest save of a field may write its result back.
  const saveTokensRef = useRef<Partial<Record<ProfileField, number>>>({});
  const draftsRef = useRef<Texts | null>(null);
  const mountedRef = useRef(true);
  draftsRef.current = drafts;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const failWith = useCallback((code: NotebookError, setError: (code: NotebookError) => void) => {
    if (code === "cancelled") return;
    if (isNotebookStoreFatalError(code)) {
      setStoreFatal(code);
    } else {
      setStoreFatal(null);
      setError(code);
    }
  }, []);

  const load = useCallback(async () => {
    const token = ++loadTokenRef.current;
    setLoadError(null);
    try {
      const next = await tauri.notebookGetPlayerProfile();
      if (!mountedRef.current || token !== loadTokenRef.current) return;
      setStoreFatal(null);
      setProfile(next);
      setDrafts(textsOf(next));
      setInvalidField(null);
    } catch (error) {
      if (!mountedRef.current || token !== loadTokenRef.current) return;
      failWith(notebookErrorCode(error), setLoadError);
    }
  }, [failWith]);

  useEffect(() => {
    void load();
  }, [load, revision]);

  const save = useCallback(
    async (field: ProfileField) => {
      if (!profile || !drafts) return;
      const text = drafts[field].trim();
      if (text === textsOf(profile)[field]) return;
      // Over the limit nothing is sent: the draft stays and the field says why.
      if (trimmedLength(text) > profileFieldMaxChars(field)) return;
      const token = (saveTokensRef.current[field] ?? 0) + 1;
      saveTokensRef.current[field] = token;
      setSaveError(null);
      setInvalidField((current) => (current === field ? null : current));
      try {
        const next = await tauri.notebookSetPlayerProfileField(field, text);
        if (!mountedRef.current || saveTokensRef.current[field] !== token) return;
        // Only this field: another field's save or a reload may have answered in between.
        setProfile((current) => (current ? withField(current, next, field) : next));
        // Typing after the blur wins: the stored text replaces the draft only when the draft is
        // still what was sent.
        if (draftsRef.current?.[field].trim() === text) {
          setDrafts((current) =>
            current ? { ...current, [field]: textsOf(next)[field] } : current,
          );
        }
        setSavedField(field);
      } catch (error) {
        if (!mountedRef.current || saveTokensRef.current[field] !== token) return;
        const code = notebookErrorCode(error);
        if (code === "invalidInput") {
          setInvalidField(field);
          return;
        }
        failWith(code, setSaveError);
      }
    },
    [drafts, failWith, profile],
  );

  if (storeFatal) {
    return (
      <NotebookStoreFatalCard
        storeFatal={storeFatal}
        onStoreFatalChange={setStoreFatal}
        onRecovered={() => {
          setStoreFatal(null);
          void load();
        }}
      />
    );
  }

  if (loadError) {
    return (
      <Alert
        color="danger"
        variant="light"
        icon={<AlertCircle size="1rem" />}
        data-testid="coach-profile-error"
      >
        <Group justify="space-between" align="center" gap="sm" wrap="wrap">
          <Text size="sm">{formatNotebookErrorMessage(t, loadError)}</Text>
          <Button
            size="xs"
            variant="default"
            onClick={() => void load()}
            data-testid="coach-profile-retry"
          >
            {t("Common.Retry")}
          </Button>
        </Group>
      </Alert>
    );
  }

  if (!profile || !drafts) {
    return (
      <Group justify="center" py="lg" data-testid="coach-profile-loading">
        <Loader size="sm" />
      </Group>
    );
  }

  return (
    <Card withBorder radius="lg" padding="lg" className={classes.card} data-testid="coach-profile">
      <Stack gap="md">
        <Stack gap={4}>
          <Title order={2} size="h4">
            {t("Coach.Profile.Title")}
          </Title>
          <Text size="sm" c="dimmed">
            {t("Coach.Profile.Intro")}
          </Text>
        </Stack>
        {saveError && (
          <Alert
            color="danger"
            variant="light"
            icon={<AlertCircle size="1rem" />}
            data-testid="coach-profile-save-error"
          >
            <Text size="sm">{formatNotebookErrorMessage(t, saveError)}</Text>
          </Alert>
        )}
        {PROFILE_FIELDS.map((field) => {
          const stored = profile.fields.find((value) => value.field === field);
          const byCoach = stored?.writer === "coach" && drafts[field] === stored.text;
          const max = profileFieldMaxChars(field);
          const length = trimmedLength(drafts[field]);
          const overLimit = length > max;
          const background = field === "background";
          return (
            <Stack key={field} gap={2}>
              <Textarea
                label={label(field)}
                description={background ? t("Coach.Profile.BackgroundHint") : undefined}
                value={drafts[field]}
                error={
                  overLimit
                    ? t("Coach.Profile.TooLong", { count: length - max })
                    : invalidField === field
                      ? t("Coach.Profile.Invalid")
                      : undefined
                }
                autosize
                minRows={background ? 4 : 2}
                maxRows={background ? 16 : 8}
                onChange={(event) => {
                  const value = event.currentTarget.value;
                  setSavedField(null);
                  setInvalidField((current) => (current === field ? null : current));
                  setDrafts((current) => (current ? { ...current, [field]: value } : current));
                }}
                onBlur={() => void save(field)}
                data-testid={`coach-profile-field-${field}`}
              />
              <Group gap="xs" justify="space-between">
                <Text size="xs" c="dimmed">
                  {byCoach
                    ? t("Coach.Profile.WrittenByCoach")
                    : savedField === field
                      ? t("Coach.Profile.Saved")
                      : ""}
                </Text>
                <Text
                  size="xs"
                  c={overLimit ? "danger" : "dimmed"}
                  className={classes.tabular}
                  data-testid={`coach-profile-count-${field}`}
                >
                  {length}/{max}
                </Text>
              </Group>
            </Stack>
          );
        })}
      </Stack>
    </Card>
  );
}
