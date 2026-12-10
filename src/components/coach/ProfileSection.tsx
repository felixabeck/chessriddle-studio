import { Alert, Button, Card, Group, Loader, Stack, Text, Textarea, Title } from "@mantine/core";
import { AlertCircle } from "lucide-react";
import { useAtomValue } from "jotai";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { NotebookError, PlayerProfile, ProfileField } from "@/bindings";
import { notebookErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import { MAX_QUESTION_CHARS } from "@/state/coach";
import { coachEnabledAtom } from "@/state/coachAvailability";
import { charCount } from "@/utils/coach/charCount";
import classes from "./CoachPage.module.css";
import { isNotebookStoreFatalError, type NotebookStoreFatalState } from "./coachPageState";
import { formatNotebookErrorMessage } from "./NotebookEntryDialog";
import { NotebookSection } from "./NotebookSection";
import { NotebookStoreFatalCard } from "./NotebookStoreFatalCard";
import { PROFILE_FIELDS, useProfileFieldLabel } from "./profileFields";

/** Most characters of one short field, as the native store allows (`MAX_PROFILE_FIELD_CHARS`). */
export const PROFILE_FIELD_MAX_CHARS = 600;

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
 * The drafts after a reload brought `next`: a field the player has changed since `previous` was
 * loaded keeps its draft, since a field saves only on blur and an unsaved draft lives nowhere
 * else; every untouched field shows the stored text. Without drafts (the first load) or a
 * previous profile, the stored text replaces everything.
 */
function reloadedDrafts(
  drafts: Texts | null,
  previous: PlayerProfile | null,
  next: PlayerProfile,
): { drafts: Texts; kept: Set<ProfileField> } {
  const stored = textsOf(next);
  const kept = new Set<ProfileField>();
  if (!drafts || !previous) return { drafts: stored, kept };
  const loaded = textsOf(previous);
  for (const field of PROFILE_FIELDS) {
    if (drafts[field] !== loaded[field]) {
      stored[field] = drafts[field];
      kept.add(field);
    }
  }
  return { drafts: stored, kept };
}

/**
 * What the Coach knows about the player (step 21): six short fields in the player's own words that
 * the Coach keeps current with `update_profile` and reads with every question, the Coach's notes,
 * and the chess background (step 19, E), which the Coach saves from a long message with
 * `save_background` and reads with `read_background` when a question needs it. Each field is
 * saved when it loses focus; a field over its limit is not saved and says so; `revision` reloads
 * it after a Coach change, keeping any field the player has changed and not yet saved.
 */
export function ProfileSection({ revision }: { revision?: number }) {
  const { t } = useTranslation();
  const label = useProfileFieldLabel();
  const coachEnabled = useAtomValue(coachEnabledAtom);
  const [profile, setProfile] = useState<PlayerProfile | null>(null);
  const [drafts, setDrafts] = useState<Texts | null>(null);
  const [loadError, setLoadError] = useState<NotebookError | null>(null);
  // A failed save and the field it was for: the alert shows in that field's card.
  const [saveError, setSaveError] = useState<{
    code: NotebookError;
    field: ProfileField;
  } | null>(null);
  const [storeFatal, setStoreFatal] = useState<NotebookStoreFatalState | null>(null);
  const [savedField, setSavedField] = useState<ProfileField | null>(null);
  // The field whose save the store refused as invalid: its own error, not the section's.
  const [invalidField, setInvalidField] = useState<ProfileField | null>(null);
  const loadTokenRef = useRef(0);
  // One token per field: only the newest save of a field may write its result back.
  const saveTokensRef = useRef<Partial<Record<ProfileField, number>>>({});
  const draftsRef = useRef<Texts | null>(null);
  const profileRef = useRef<PlayerProfile | null>(null);
  const mountedRef = useRef(true);
  draftsRef.current = drafts;
  profileRef.current = profile;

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
      // A Coach turn, an import or an undo reloads while the player may be typing: keep what
      // they changed and have not saved yet.
      const reloaded = reloadedDrafts(draftsRef.current, profileRef.current, next);
      setProfile(next);
      setDrafts(reloaded.drafts);
      setInvalidField((current) => (current && reloaded.kept.has(current) ? current : null));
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
        failWith(code, (failed) => setSaveError({ code: failed, field }));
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

  const saveErrorAlert = (code: NotebookError) => (
    <Alert
      color="danger"
      variant="light"
      icon={<AlertCircle size="1rem" />}
      data-testid="coach-profile-save-error"
    >
      <Text size="sm">{formatNotebookErrorMessage(t, code)}</Text>
    </Alert>
  );

  const renderField = (field: ProfileField) => {
    const stored = profile.fields.find((value) => value.field === field);
    const byCoach = stored?.writer === "coach" && drafts[field] === stored.text;
    const max = profileFieldMaxChars(field);
    const length = trimmedLength(drafts[field]);
    const overLimit = length > max;
    const background = field === "background";
    return (
      <Stack key={field} gap={2}>
        <Textarea
          label={background ? undefined : label(field)}
          aria-label={background ? label(field) : undefined}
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
  };

  // Step 21: what the Coach knows about the player in one place: the short fields and the
  // Coach's notes go with every question; the chess background is read when a question needs it.
  return (
    <Stack gap="lg" data-testid="coach-profile-section">
      <Card
        withBorder
        radius="lg"
        padding="lg"
        className={classes.card}
        data-testid="coach-profile"
      >
        <Stack gap="md">
          <Stack gap={4}>
            <Title order={2} size="h4">
              {t("Coach.Profile.Title")}
            </Title>
            <Text size="sm" c="dimmed">
              {t("Coach.Profile.Intro")}
            </Text>
          </Stack>
          {saveError && saveError.field !== "background" && saveErrorAlert(saveError.code)}
          {PROFILE_FIELDS.filter((field) => field !== "background").map(renderField)}
        </Stack>
      </Card>

      {coachEnabled && (
        <Stack gap="sm" data-testid="coach-profile-notes">
          <Stack gap={4}>
            <Title order={2} size="h4">
              {t("Coach.Profile.CoachNotesTitle")}
            </Title>
            <Text size="sm" c="dimmed">
              {t("Coach.Profile.CoachNotesIntro")}
            </Text>
          </Stack>
          <NotebookSection coachNotesOnly />
        </Stack>
      )}

      <Card
        withBorder
        radius="lg"
        padding="lg"
        className={classes.card}
        data-testid="coach-profile-background"
      >
        <Stack gap="md">
          <Stack gap={4}>
            <Title order={2} size="h4">
              {t("Coach.Profile.Field.Background")}
            </Title>
            <Text size="sm" c="dimmed">
              {t("Coach.Profile.BackgroundHint")}
            </Text>
          </Stack>
          {saveError?.field === "background" && saveErrorAlert(saveError.code)}
          {renderField("background")}
        </Stack>
      </Card>
    </Stack>
  );
}
