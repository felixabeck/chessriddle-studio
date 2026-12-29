import {
  Alert,
  Button,
  Card,
  Group,
  Loader,
  Stack,
  Tabs,
  Text,
  Textarea,
  Title,
} from "@mantine/core";
import { AlertCircle } from "lucide-react";
import { useAtom, useAtomValue, useStore } from "jotai";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { NotebookError, PlayerProfile, ProfileField } from "@/bindings";
import { notebookErrorCode } from "@/platform/coach";
import { warnSafely } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import { MAX_QUESTION_CHARS } from "@/state/coach";
import { coachEnabledAtom } from "@/state/coachAvailability";
import { charCount } from "@/utils/coach/charCount";
import classes from "./CoachPage.module.css";
import { CoachChangesView } from "./CoachChangesView";
import { CoachTabs } from "./CoachTabs";
import {
  COACH_PROFILE_VIEWS,
  type CoachProfileView,
  coachNotebookShowArchivedAtom,
  coachProfileEditsAtom,
  coachStoredProfileAtom,
  isCoachProfileViewShown,
  isNotebookStoreFatalError,
  type NotebookStoreFatalState,
  type ProfileFieldEdit,
  type ProfileFieldEdits,
} from "./coachPageState";
import { editBaseOf, isEditConflict } from "./editBase";
import { formatNotebookErrorMessage } from "./notebookErrorText";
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

/** The field's stored `updatedAt`, `null` for a field without text (the store's `nothing`). */
function stampOf(profile: PlayerProfile, field: ProfileField): number | null {
  return profile.fields.find((value) => value.field === field)?.updatedAt ?? null;
}

function textsOf(profile: PlayerProfile): Texts {
  const texts = Object.fromEntries(PROFILE_FIELDS.map((field) => [field, ""])) as Texts;
  for (const value of profile.fields) texts[value.field] = value.text;
  return texts;
}

/** Text just typed on the stored text with stamp `base`. */
function newEdit(text: string, base: number | null): ProfileFieldEdit {
  return { text, base, conflict: false, error: null, restored: false, saving: null };
}

/**
 * The edits left after a read brought `next`: a field whose text the player changed since `previous`
 * was read keeps its edit, since a field saves only on blur and unsaved text lives nowhere else;
 * a text that is the stored one has nothing left to save. A field with a save on the way waits for
 * its answer. `afterReturn`: the first read of a visit, so a text left over from the last one is
 * marked, and no one is typing yet, so the spaces a save would trim do not count.
 */
function editsAfterRead(
  edits: ProfileFieldEdits,
  previous: PlayerProfile | null,
  next: PlayerProfile,
  afterReturn: boolean,
): ProfileFieldEdits {
  const before = previous ? textsOf(previous) : null;
  const stored = textsOf(next);
  const kept: ProfileFieldEdits = {};
  for (const field of PROFILE_FIELDS) {
    const edit = edits[field];
    if (!edit) continue;
    const text = afterReturn ? edit.text.trim() : edit.text;
    const settled = text === stored[field] || text === before?.[field];
    if (settled && edit.saving === null) continue;
    kept[field] = { ...edit, restored: edit.restored || (afterReturn && !settled) };
  }
  return kept;
}

/** The fields a tab of the section edits. */
function fieldsOfView(view: CoachProfileView): readonly ProfileField[] {
  switch (view) {
    case "about":
      return PROFILE_FIELDS.filter((field) => field !== "background");
    case "background":
      return ["background"];
    default:
      return [];
  }
}

/**
 * What the Coach knows about the player (step 21), one tab per part: six short fields in the player's own words that
 * the Coach keeps current with `update_profile` and reads with every question, the Coach's notes,
 * the procedures the player wants followed, and the chess background (step 19, E), which the Coach
 * writes with the player through `save_background` and reads with `read_background` when a
 * question needs it, and the Coach's newest changes. Unsaved text lives in the window
 * (`coachProfileEditsAtom`), not in a tab or in this section, so a tab change and leaving the section
 * keep it; a tab whose text was not saved carries a mark. Each field is saved when it loses focus; a
 * field over its limit is not saved and says so; `revision` reloads it after a Coach change, keeping
 * any field the player has changed and not yet saved. A save carries the stamp its text started from
 * (f-20261211-10), so a Coach write stored while the player typed is refused: the field keeps the
 * text and offers to save it over that change or to keep the change.
 */
export function ProfileSection({
  activeView,
  onViewChange,
  revision,
}: {
  activeView: CoachProfileView;
  onViewChange: (next: CoachProfileView) => void;
  revision?: number;
}) {
  const { t } = useTranslation();
  const label = useProfileFieldLabel();
  const coachEnabled = useAtomValue(coachEnabledAtom);
  const atoms = useStore();
  const [profile, setProfile] = useAtom(coachStoredProfileAtom);
  const [edits, setEdits] = useAtom(coachProfileEditsAtom);
  // The stored profile outlives the section, so each visit shows it only once it was read again.
  const [loaded, setLoaded] = useState(false);
  const loadedRef = useRef(false);
  const [loadError, setLoadError] = useState<NotebookError | null>(null);
  const [storeFatal, setStoreFatal] = useState<NotebookStoreFatalState | null>(null);
  const [savedField, setSavedField] = useState<ProfileField | null>(null);
  const loadTokenRef = useRef(0);
  const mountedRef = useRef(true);
  // The numbers on the tabs of the two lists, counted as the lists show them; `null` until read.
  const showArchived = useAtomValue(coachNotebookShowArchivedAtom);
  const [listCounts, setListCounts] = useState<{ notes: number; procedures: number } | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const setEdit = useCallback(
    (field: ProfileField, edit: ProfileFieldEdit | null) => {
      setEdits((current) => {
        const next = { ...current };
        if (edit) next[field] = edit;
        else delete next[field];
        return next;
      });
    },
    [setEdits],
  );

  const failWith = useCallback((code: NotebookError, setError?: (code: NotebookError) => void) => {
    if (code === "cancelled") return;
    if (isNotebookStoreFatalError(code)) {
      setStoreFatal(code);
    } else {
      setStoreFatal(null);
      setError?.(code);
    }
  }, []);

  const load = useCallback(async () => {
    const token = ++loadTokenRef.current;
    const previous = atoms.get(coachStoredProfileAtom);
    setLoadError(null);
    try {
      const next = await tauri.notebookGetPlayerProfile();
      if (!mountedRef.current || token !== loadTokenRef.current) return;
      if (atoms.get(coachStoredProfileAtom) !== previous) {
        // A save was stored while this read was on its way: it may hold the text from before it.
        void load();
        return;
      }
      setStoreFatal(null);
      // A Coach turn, an import or an undo reloads while the player may be typing: keep what
      // they changed and have not saved yet. The first read of a visit finds what they left.
      setEdits((current) => editsAfterRead(current, previous, next, !loadedRef.current));
      setProfile(next);
      loadedRef.current = true;
      setLoaded(true);
    } catch (error) {
      if (!mountedRef.current || token !== loadTokenRef.current) return;
      failWith(notebookErrorCode(error), setLoadError);
    }
  }, [atoms, failWith, setEdits, setProfile]);

  useEffect(() => {
    void load();
  }, [load, revision]);

  useEffect(() => {
    if (!coachEnabled || storeFatal) return;
    let stale = false;
    // One entry is the smallest page; only the counts are used.
    tauri
      .notebookListEntries({
        kind: "coachNote",
        includeArchived: showArchived,
        search: null,
        limit: 1,
        offset: 0,
      })
      .then(
        ({ counts }) => {
          if (!stale) setListCounts({ notes: counts.coachNotes, procedures: counts.procedures });
        },
        (error: unknown) => {
          if (stale) return;
          const code = notebookErrorCode(error);
          if (isNotebookStoreFatalError(code)) {
            setStoreFatal(code);
          } else if (code !== "cancelled") {
            // The open list reports its own failed read; a number alone needs no message.
            warnSafely(`coach: failed to count the profile lists (${code})`);
          }
        },
      );
    return () => {
      stale = true;
    };
  }, [coachEnabled, revision, showArchived, storeFatal]);

  // A save may answer after the player left the section: its result still goes to the window's edits.
  const save = useCallback(
    async (field: ProfileField) => {
      const stored = atoms.get(coachStoredProfileAtom);
      const edit = atoms.get(coachProfileEditsAtom)[field];
      if (!stored || !edit) return;
      const text = edit.text.trim();
      if (text === textsOf(stored)[field]) {
        // Nothing to write, and a refused save is settled. A save on the way still decides what
        // the store holds.
        if (edit.saving === null) setEdit(field, null);
        return;
      }
      // Over the limit nothing is sent: the text stays and the field says why.
      if (trimmedLength(text) > profileFieldMaxChars(field)) return;
      // Leaving the field again without a change: the save on its way holds this text.
      if (edit.saving?.text === text) return;
      // Only the newest save of a field may write its result back.
      const saving = { text };
      setEdit(field, { ...edit, error: null, saving });
      try {
        const next = await tauri.notebookSetPlayerProfileField(
          field,
          text,
          editBaseOf(edit.base, edit.conflict),
        );
        const current = atoms.get(coachProfileEditsAtom)[field];
        if (current?.saving !== saving) return;
        // Only this field: another field's save or a reload may have answered in between.
        setProfile((shown) => (shown ? withField(shown, next, field) : next));
        // Typing after the blur wins: it stays, and starts from what was stored just now.
        setEdit(
          field,
          current.text.trim() === text ? null : newEdit(current.text, stampOf(next, field)),
        );
        setSavedField(field);
      } catch (error) {
        const current = atoms.get(coachProfileEditsAtom)[field];
        if (current?.saving !== saving) return;
        const failed = { ...current, saving: null };
        const code = notebookErrorCode(error);
        if (isEditConflict(code)) {
          // Nothing was written: show the field's change behind the text, keep the text, and let
          // the next save replace that change on purpose.
          setEdit(field, { ...failed, conflict: true });
          if (mountedRef.current) void load();
          return;
        }
        // Kept on the field also when the store failed as a whole: this section may be gone.
        setEdit(field, { ...failed, error: code === "cancelled" ? null : code });
        failWith(code);
      }
    },
    [atoms, failWith, load, setEdit, setProfile],
  );

  /** Drops the text a save was refused for and shows the field as stored now. */
  const keepStoredChange = useCallback(
    (field: ProfileField) => {
      setEdit(field, null);
      void load();
    },
    [load, setEdit],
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

  if (!loaded || !profile) {
    return (
      <Group justify="center" py="lg" data-testid="coach-profile-loading">
        <Loader size="sm" />
      </Group>
    );
  }

  const storedTexts = textsOf(profile);
  const shownText = (field: ProfileField) => edits[field]?.text ?? storedTexts[field];

  /** The first failed save among `fields` that does not show on its own field. */
  const saveErrorAlert = (fields: readonly ProfileField[]) => {
    const code = fields
      .map((field) => edits[field]?.error)
      .find((error) => error && error !== "invalidInput");
    if (!code) return null;
    return (
      <Alert
        color="danger"
        variant="light"
        icon={<AlertCircle size="1rem" />}
        data-testid="coach-profile-save-error"
      >
        <Text size="sm">{formatNotebookErrorMessage(t, code)}</Text>
      </Alert>
    );
  };

  const renderField = (field: ProfileField) => {
    const stored = profile.fields.find((value) => value.field === field);
    const edit = edits[field];
    const text = shownText(field);
    const byCoach = stored?.writer === "coach" && text === stored.text;
    const max = profileFieldMaxChars(field);
    const length = trimmedLength(text);
    const overLimit = length > max;
    const background = field === "background";
    return (
      <Stack key={field} gap={2}>
        <Textarea
          label={background ? undefined : label(field)}
          aria-label={background ? label(field) : undefined}
          value={text}
          error={
            overLimit
              ? t("Coach.Profile.TooLong", { count: length - max })
              : edit?.error === "invalidInput"
                ? t("Coach.Profile.Invalid")
                : undefined
          }
          autosize
          minRows={background ? 4 : 2}
          maxRows={background ? 16 : 8}
          onChange={(event) => {
            const value = event.currentTarget.value;
            setSavedField(null);
            // Read now, not as rendered: a save may have answered since.
            const current = atoms.get(coachProfileEditsAtom)[field];
            const base = stampOf(atoms.get(coachStoredProfileAtom) ?? profile, field);
            setEdit(
              field,
              current
                ? {
                    ...current,
                    text: value,
                    error: current.error === "invalidInput" ? null : current.error,
                  }
                : newEdit(value, base),
            );
          }}
          onBlur={() => void save(field)}
          data-testid={`coach-profile-field-${field}`}
        />
        {edit?.conflict && (
          <Alert
            color="warning"
            variant="light"
            icon={<AlertCircle size="1rem" />}
            data-testid={`coach-profile-conflict-${field}`}
          >
            <Stack gap="xs">
              <Text size="sm">{t("Coach.Profile.Conflict")}</Text>
              <Group gap="xs">
                {/* Pressing a button keeps the focus in the field, so its blur cannot save first. */}
                <Button
                  size="xs"
                  variant="default"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => void save(field)}
                  data-testid={`coach-profile-conflict-replace-${field}`}
                >
                  {t("Coach.Profile.ConflictReplace")}
                </Button>
                <Button
                  size="xs"
                  variant="subtle"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => keepStoredChange(field)}
                  data-testid={`coach-profile-conflict-keep-${field}`}
                >
                  {t("Coach.Profile.ConflictKeep")}
                </Button>
              </Group>
            </Stack>
          </Alert>
        )}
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

  /** The field holds text the store does not have: a save could not be made, or the player left. */
  const isUnsaved = (field: ProfileField) => {
    const edit = edits[field];
    return (
      edit !== undefined &&
      (edit.conflict ||
        edit.error !== null ||
        edit.restored ||
        trimmedLength(edit.text) > profileFieldMaxChars(field))
    );
  };

  const tabLabels: Record<CoachProfileView, string> = {
    about: t("Coach.Profile.AboutTab"),
    notes: t("Coach.Profile.CoachNotesTitle"),
    procedures: t("Coach.Profile.ProceduresTitle"),
    background: t("Coach.Profile.Field.Background"),
    changes: t("Coach.Notebook.Changes.Heading"),
  };
  const tabCounts: Partial<Record<CoachProfileView, number>> = listCounts ?? {};

  const shownViews = COACH_PROFILE_VIEWS.filter((view) =>
    isCoachProfileViewShown(view, coachEnabled),
  );

  const renderPanel = (view: CoachProfileView) => {
    switch (view) {
      case "about":
        return (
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
              {saveErrorAlert(fieldsOfView(view))}
              {fieldsOfView(view).map(renderField)}
            </Stack>
          </Card>
        );
      case "notes":
        return (
          <Stack gap="sm" data-testid="coach-profile-notes">
            <Text size="sm" c="dimmed">
              {t("Coach.Profile.CoachNotesIntro")}
            </Text>
            <NotebookSection onlyKind="coachNote" />
          </Stack>
        );
      case "procedures":
        return (
          <Stack gap="sm" data-testid="coach-profile-procedures">
            <Text size="sm" c="dimmed">
              {t("Coach.Profile.ProceduresIntro")}
            </Text>
            <NotebookSection onlyKind="procedure" />
          </Stack>
        );
      case "background":
        return (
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
              {saveErrorAlert(fieldsOfView(view))}
              {fieldsOfView(view).map(renderField)}
            </Stack>
          </Card>
        );
      case "changes":
        return <CoachChangesView onStoreFatal={setStoreFatal} />;
    }
  };

  return (
    <div className={classes.notebookSection} data-testid="coach-profile-section">
      <CoachTabs
        value={activeView}
        onChange={onViewChange}
        tabs={shownViews.map((view) => ({
          value: view,
          label: tabLabels[view],
          testId: `coach-profile-tab-${view}`,
          count: tabCounts[view],
          alert: fieldsOfView(view).some(isUnsaved)
            ? {
                label: t("Coach.Profile.TabUnsaved"),
                testId: `coach-profile-tab-unsaved-${view}`,
              }
            : undefined,
        }))}
      >
        {shownViews.map((view) => (
          <Tabs.Panel key={view} value={view} pt="md">
            {view === activeView && renderPanel(view)}
          </Tabs.Panel>
        ))}
      </CoachTabs>
    </div>
  );
}
