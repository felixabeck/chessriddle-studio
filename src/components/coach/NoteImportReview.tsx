import {
  Anchor,
  Badge,
  Button,
  Group,
  Paper,
  SegmentedControl,
  Stack,
  Switch,
  Text,
  Textarea,
  TextInput,
  Title,
} from "@mantine/core";
import { useNavigate } from "@tanstack/react-router";
import { useStore } from "jotai";
import { Pencil } from "lucide-react";
import { memo, useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { DocumentPicture, PersonalPlanProposal, TrainingPlan } from "@/bindings";
import {
  cancelImportEdit,
  changeImportEdit,
  finishImportEdit,
  type ImportEdit,
  type ImportKind,
  type ImportProposal,
  type ImportRun,
  importEditErrors,
  importPartNumber,
  importPicture,
  importPlanOpened,
  openImportEdit,
  updateImportProposal,
} from "@/state/noteImport";
import { MAX_PART_ENTRIES } from "@/utils/coach/importParts";
import { mergeImportPlans } from "@/utils/coach/importPlan";
import { hasNotebookDraftErrors } from "@/utils/coach/notebook";
import { openPlanProposalReview } from "./coachPageState";
import { showReviewCard } from "./importReviewCards";
import { formatNotebookFieldError } from "./NotebookEntryDialog";
import { PicturesBar, ProposalPicture, type ReviewPictureReads } from "./NoteImportPictures";
import { PersonalPlanProposalCard } from "./PersonalPlanProposalCard";

/** Changes the run as it is when the change arrives, not as it was when it was shown. */
type ChangeRun = (update: (run: ImportRun) => ImportRun) => void;

const KINDS: readonly ImportKind[] = ["principle", "lesson", "note"];

/**
 * The review of an import (Coach step 5a, I5): every proposal grouped by kind in the document's
 * order with its switch and a small editor, the plan proposal, and what was not imported.
 */
export function NoteImportReview({
  run,
  reads,
  onChange,
}: {
  run: ImportRun;
  /** The reading of the document's pictures, owned by the dialog (plan 5c, V3). */
  reads: ReviewPictureReads;
  /** Stable across renders: typing in one editor renders no other card. */
  onChange: ChangeRun;
}) {
  const { t } = useTranslation();
  const titles = useMemo(
    () => new Map(run.proposals.map((proposal) => [proposal.id, proposal.title])),
    [run.proposals],
  );
  const kindTitles: Record<ImportKind, string> = {
    principle: t("Coach.Notebook.Tab.Principles"),
    lesson: t("Coach.Notebook.Tab.Lessons"),
    note: t("Coach.Notebook.Tab.Notes"),
  };

  return (
    <Stack gap="lg" data-testid="note-import-review">
      {(run.comparison === "skipped" || run.comparison === "failed") && (
        <Text size="sm" c="dimmed" data-testid="note-import-compare-missing">
          {t(
            run.comparison === "skipped"
              ? "Coach.Import.Review.CompareSkipped"
              : "Coach.Import.Review.CompareFailed",
          )}
        </Text>
      )}
      <PicturesBar run={run} reads={reads} />
      {run.proposals.length === 0 && (
        <Text size="sm" c="dimmed" data-testid="note-import-review-empty">
          {t("Coach.Import.Review.Empty")}
        </Text>
      )}
      {KINDS.map((kind) => {
        const proposals = run.proposals.filter((proposal) => proposal.kind === kind);
        if (proposals.length === 0) return null;
        return (
          <Stack key={kind} gap="sm" data-testid={`note-import-kind-${kind}`}>
            <Title order={3} size="h5">
              {kindTitles[kind]}
            </Title>
            {proposals.map((proposal) => (
              <ProposalCard
                key={proposal.id}
                proposal={proposal}
                edit={run.edits.get(proposal.id)}
                picture={importPicture(run.source, proposal.picture)}
                reads={reads}
                titles={titles}
                onChange={onChange}
              />
            ))}
          </Stack>
        );
      })}

      <ImportPlan run={run} onOpened={() => onChange(importPlanOpened)} />

      <NotImported run={run} />
    </Stack>
  );
}

/** The training plan the run proposes, in the review and after a save that left it unopened. */
export function ImportPlan({ run, onOpened }: { run: ImportRun; onOpened: () => void }) {
  const { t } = useTranslation();
  const store = useStore();
  const navigate = useNavigate();
  const merged = useMemo(() => mergeImportPlans(run.plans), [run.plans]);
  if (!merged) return null;
  const reviewPlan = (proposal: PersonalPlanProposal, loadedPlan: TrainingPlan | null) => {
    openPlanProposalReview(store, navigate, proposal, loadedPlan);
    onOpened();
  };
  return (
    <Stack gap="xs" data-testid="note-import-plan">
      <Title order={3} size="h5">
        {t("Coach.Import.Review.PlanTitle")}
      </Title>
      {(run.planShortened || merged.shortened) && (
        <Text size="xs" c="dimmed" data-testid="note-import-plan-shortened">
          {t("Coach.Import.Review.PlanShortened")}
        </Text>
      )}
      <PersonalPlanProposalCard proposal={merged.proposal} onReviewReady={reviewPlan} />
    </Stack>
  );
}

/** The id of a proposal's card, the target of the links of the marks and of a held save. */
export function proposalAnchor(id: number): string {
  return `note-import-proposal-${id}`;
}

const ProposalCard = memo(function ProposalCard({
  proposal,
  edit,
  picture,
  reads,
  titles,
  onChange,
}: {
  proposal: ImportProposal;
  /** Its open editor, or none. */
  edit: ImportEdit | undefined;
  /** The document's picture the proposal speaks about, when the import has it. */
  picture: DocumentPicture | null;
  reads: ReviewPictureReads;
  titles: Map<number, string>;
  onChange: ChangeRun;
}) {
  const { t } = useTranslation();
  const { id } = proposal;
  const links: { kind: string; label: string; other: number; reason: string | null }[] = [
    ...(proposal.doubleOf === null
      ? []
      : [
          {
            kind: "double",
            label: t("Coach.Import.Mark.DoubleOf"),
            other: proposal.doubleOf,
            reason: null,
          },
        ]),
    ...proposal.same.map(({ other, reason }) => ({
      kind: "same",
      label: t("Coach.Import.Mark.SameAs"),
      other,
      reason,
    })),
    ...proposal.contradicts.map(({ other, reason }) => ({
      kind: "contradiction",
      label: t("Coach.Import.Mark.Contradicts"),
      other,
      reason,
    })),
  ];
  // "Already in the notebook" wins over a known mark: the exact match says more (step 8, A8).
  const known = proposal.inNotebook ? [] : proposal.known;
  const hasBadges =
    proposal.group ||
    proposal.shortened ||
    proposal.inNotebook ||
    known.length > 0 ||
    proposal.doubleOf !== null ||
    proposal.same.length > 0 ||
    proposal.contradicts.length > 0;

  return (
    <Paper
      withBorder
      radius="lg"
      p="sm"
      id={proposalAnchor(proposal.id)}
      tabIndex={-1}
      data-testid="note-import-proposal"
    >
      <Stack gap="xs">
        <Group justify="space-between" align="flex-start" wrap="nowrap" gap="sm">
          <Text fw={600} size="sm" style={{ overflowWrap: "anywhere", minWidth: 0 }}>
            {proposal.title}
          </Text>
          <Switch
            checked={proposal.include}
            onChange={(event) => {
              const include = event.currentTarget.checked;
              onChange((run) => updateImportProposal(run, id, { include }));
            }}
            label={t("Coach.Import.Review.Include")}
            labelPosition="left"
            size="sm"
            style={{ flexShrink: 0 }}
            data-testid="note-import-include"
          />
        </Group>
        {hasBadges && (
          <Group gap="xs" wrap="wrap">
            {proposal.group && (
              <Badge variant="light" color="gray" data-testid="note-import-group">
                {proposal.group}
              </Badge>
            )}
            {proposal.inNotebook && (
              <Badge variant="light" color="gray" data-testid="note-import-mark-in-notebook">
                {t("Coach.Import.Mark.InNotebook")}
              </Badge>
            )}
            {known.length > 0 && (
              <Badge variant="light" color="gray" data-testid="note-import-mark-known">
                {t("Coach.Import.Mark.Known")}
              </Badge>
            )}
            {proposal.doubleOf !== null && (
              <Badge variant="light" color="gray" data-testid="note-import-mark-double">
                {t("Coach.Import.Mark.Double")}
              </Badge>
            )}
            {proposal.same.length > 0 && (
              <Badge variant="light" color="gray" data-testid="note-import-mark-same">
                {t("Coach.Import.Mark.Same")}
              </Badge>
            )}
            {proposal.contradicts.length > 0 && (
              <Badge variant="light" color="gold" data-testid="note-import-mark-contradiction">
                {t("Coach.Import.Mark.Contradiction")}
              </Badge>
            )}
            {proposal.shortened && (
              <Badge variant="light" color="gray" data-testid="note-import-mark-shortened">
                {t("Coach.Import.Mark.Shortened")}
              </Badge>
            )}
          </Group>
        )}
        {known.map(({ title, reason }, index) => (
          <Stack key={`known-${index}`} gap={2} data-testid="note-import-known">
            <Text size="xs" style={{ overflowWrap: "anywhere" }}>
              {t("Coach.Import.Mark.KnownAs")}{" "}
              <Text span size="xs" fw={500}>
                {title}
              </Text>
            </Text>
            {reason && (
              <Text size="xs" c="dimmed" style={{ overflowWrap: "anywhere" }}>
                {reason}
              </Text>
            )}
          </Stack>
        ))}
        {links.map(({ kind, label, other, reason }) => (
          <Stack key={`${kind}-${other}`} gap={2} data-testid={`note-import-link-${kind}`}>
            <Text size="xs" style={{ overflowWrap: "anywhere" }}>
              {label}{" "}
              <Anchor
                component="button"
                type="button"
                size="xs"
                ta="start"
                onClick={() => showReviewCard(proposalAnchor(other))}
                data-testid="note-import-link"
              >
                {titles.get(other) ?? ""}
              </Anchor>
            </Text>
            {reason && (
              <Text size="xs" c="dimmed" style={{ overflowWrap: "anywhere" }}>
                {reason}
              </Text>
            )}
          </Stack>
        ))}
        {picture && proposal.picture !== null && (
          <ProposalPicture
            proposal={proposal}
            number={proposal.picture}
            picture={picture}
            reads={reads}
          />
        )}
        {edit ? (
          <ProposalEditor
            edit={edit}
            onChange={(patch) => onChange((run) => changeImportEdit(run, id, patch))}
            onDone={() => onChange((run) => finishImportEdit(run, id) ?? run)}
            onCancel={() => onChange((run) => cancelImportEdit(run, id))}
          />
        ) : (
          <>
            {proposal.body.trim() !== "" && (
              <Text
                size="sm"
                lineClamp={8}
                style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}
                data-testid="note-import-body"
              >
                {proposal.body}
              </Text>
            )}
            <Group gap="xs">
              <Button
                size="compact-sm"
                variant="subtle"
                leftSection={<Pencil size="0.875rem" aria-hidden />}
                onClick={() => onChange((run) => openImportEdit(run, id))}
                data-testid="note-import-edit"
              >
                {t("Coach.Import.Review.Edit")}
              </Button>
            </Group>
          </>
        )}
      </Stack>
    </Paper>
  );
});

/**
 * The review's own small editor: title, body, group and kind, checked against the notebook's
 * bounds. A change that breaks one is not taken; the reason stands beside the field. What is typed
 * is kept with the run, where the save finds it.
 */
function ProposalEditor({
  edit,
  onChange,
  onDone,
  onCancel,
}: {
  edit: ImportEdit;
  onChange: (patch: Partial<ImportEdit>) => void;
  onDone: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const { kind, title, body, group } = edit;
  const errors = importEditErrors(edit);
  const invalid = hasNotebookDraftErrors(errors);

  return (
    <Stack gap="xs" data-review-editor data-testid="note-import-editor">
      <SegmentedControl
        size="xs"
        value={kind}
        onChange={(value) => onChange({ kind: value as ImportKind })}
        data={KINDS.map((value) => ({
          value,
          label: t(
            value === "principle"
              ? "Coach.Notebook.Kind.Principle"
              : value === "lesson"
                ? "Coach.Notebook.Kind.Lesson"
                : "Coach.Notebook.Kind.Note",
          ),
        }))}
        aria-label={t("Coach.Notebook.Dialog.KindLabel")}
        data-testid="note-import-editor-kind"
      />
      <TextInput
        label={t("Coach.Notebook.Dialog.TitleLabel")}
        value={title}
        onChange={(event) => onChange({ title: event.currentTarget.value })}
        error={formatNotebookFieldError(t, errors.title)}
        data-testid="note-import-editor-title"
      />
      <Textarea
        label={t("Coach.Notebook.Dialog.BodyLabel")}
        autosize
        minRows={3}
        maxRows={12}
        value={body}
        onChange={(event) => onChange({ body: event.currentTarget.value })}
        error={formatNotebookFieldError(t, errors.body)}
        data-testid="note-import-editor-body"
      />
      <TextInput
        label={t("Coach.Notebook.Dialog.GroupLabel")}
        value={group}
        onChange={(event) => onChange({ group: event.currentTarget.value })}
        error={formatNotebookFieldError(t, errors.group)}
        data-testid="note-import-editor-group"
      />
      <Group gap="xs" justify="flex-end">
        <Button size="xs" variant="subtle" onClick={onCancel}>
          {t("Common.Cancel")}
        </Button>
        <Button
          size="xs"
          variant="default"
          disabled={invalid}
          onClick={onDone}
          data-testid="note-import-editor-done"
        >
          {t("Coach.Import.Review.EditDone")}
        </Button>
      </Group>
    </Stack>
  );
}

function NotImported({ run }: { run: ImportRun }) {
  const { t } = useTranslation();
  const picturesLeftOut = run.source.kind === "file" ? run.source.picturesLeftOut : 0;
  if (
    run.leftOut.length === 0 &&
    run.notRead.length === 0 &&
    run.leftByBound.length === 0 &&
    run.unusable === 0 &&
    run.beyondLimit === 0 &&
    run.repeats === 0 &&
    picturesLeftOut === 0
  ) {
    return null;
  }
  const partList = (parts: number[]) => parts.map((part) => importPartNumber(run, part)).join(", ");
  return (
    <Paper variant="inset" withBorder radius="lg" p="sm" data-testid="note-import-not-imported">
      <Stack gap="xs">
        <Title order={3} size="h5">
          {t("Coach.Import.Review.NotImported")}
        </Title>
        {run.leftOut.map(({ part, lines }) => (
          <Stack key={part} gap={2} data-testid="note-import-left-out">
            <Text size="xs" fw={500}>
              {t("Coach.Import.Review.PartLabel", { number: importPartNumber(run, part) })}
            </Text>
            {lines.map((line, index) => (
              <Text key={index} size="sm" style={{ overflowWrap: "anywhere" }}>
                {line}
              </Text>
            ))}
          </Stack>
        ))}
        {run.notRead.length > 0 && (
          <Text size="sm" data-testid="note-import-not-read">
            {t("Coach.Import.Review.NotRead", {
              count: run.notRead.length,
              parts: partList(run.notRead),
            })}
          </Text>
        )}
        {run.leftByBound.length > 0 && (
          <Text size="sm" data-testid="note-import-not-read-limit">
            {t("Coach.Import.Review.NotReadLimit", {
              count: run.leftByBound.length,
              parts: partList(run.leftByBound),
            })}
          </Text>
        )}
        {run.unusable > 0 && (
          <Text size="sm" data-testid="note-import-unusable">
            {t("Coach.Import.Review.Unusable", { count: run.unusable })}
          </Text>
        )}
        {run.repeats > 0 && (
          <Text size="sm" data-testid="note-import-repeats">
            {t("Coach.Import.Review.Repeats", { count: run.repeats })}
          </Text>
        )}
        {run.beyondLimit > 0 && (
          <Text size="sm" data-testid="note-import-beyond-limit">
            {t("Coach.Import.Review.BeyondLimit", {
              count: run.beyondLimit,
              max: MAX_PART_ENTRIES,
            })}
          </Text>
        )}
        {picturesLeftOut > 0 && (
          <Text size="sm" data-testid="note-import-pictures-left-out">
            {t("Coach.Import.Review.PicturesLeftOut", { count: picturesLeftOut })}
          </Text>
        )}
      </Stack>
    </Paper>
  );
}
