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
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { DocumentPicture, PersonalPlanProposal, TrainingPlan } from "@/bindings";
import {
  type ImportKind,
  type ImportProposal,
  type ImportRun,
  importPicture,
  updateImportProposal,
} from "@/state/noteImport";
import { mergeImportPlans } from "@/utils/coach/importPlan";
import { hasNotebookDraftErrors, prepareNotebookDraft } from "@/utils/coach/notebook";
import classes from "./CoachPage.module.css";
import { openPlanProposalReview } from "./coachPageState";
import { formatNotebookFieldError } from "./NotebookEntryDialog";
import { PersonalPlanProposalCard } from "./PersonalPlanProposalCard";
import { PictureThumbnail } from "./PictureThumbnail";

const KINDS: readonly ImportKind[] = ["principle", "lesson", "note"];

/**
 * The review of an import (Coach step 5a, I5): every proposal grouped by kind in the document's
 * order with its switch and a small editor, the plan proposal, and what was not imported.
 */
export function NoteImportReview({
  run,
  onChange,
}: {
  run: ImportRun;
  onChange: (next: ImportRun) => void;
}) {
  const { t } = useTranslation();
  const store = useStore();
  const navigate = useNavigate();
  const merged = useMemo(() => mergeImportPlans(run.plans), [run.plans]);
  const titles = useMemo(
    () => new Map(run.proposals.map((proposal) => [proposal.id, proposal.title])),
    [run.proposals],
  );
  const kindTitles: Record<ImportKind, string> = {
    principle: t("Coach.Notebook.Tab.Principles"),
    lesson: t("Coach.Notebook.Tab.Lessons"),
    note: t("Coach.Notebook.Tab.Notes"),
  };

  const reviewPlan = (proposal: PersonalPlanProposal, loadedPlan: TrainingPlan | null) =>
    openPlanProposalReview(store, navigate, proposal, loadedPlan);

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
                picture={importPicture(run.source, proposal.picture)}
                titles={titles}
                onChange={(patch) => onChange(updateImportProposal(run, proposal.id, patch))}
              />
            ))}
          </Stack>
        );
      })}

      {merged && (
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
      )}

      <NotImported run={run} />
    </Stack>
  );
}

type ProposalPatch = Partial<Pick<ImportProposal, "kind" | "title" | "body" | "group" | "include">>;

/** The id of a proposal's card, the target of the links of the marks. */
function proposalAnchor(id: number): string {
  return `note-import-proposal-${id}`;
}

function showProposal(id: number) {
  const card = document.getElementById(proposalAnchor(id));
  card?.scrollIntoView({ block: "center" });
  card?.focus({ preventScroll: true });
}

function ProposalCard({
  proposal,
  picture,
  titles,
  onChange,
}: {
  proposal: ImportProposal;
  /** The document's picture the proposal speaks about, when the import has it. */
  picture: DocumentPicture | null;
  titles: Map<number, string>;
  onChange: (patch: ProposalPatch) => void;
}) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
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
  const hasBadges =
    proposal.group ||
    proposal.shortened ||
    proposal.inNotebook ||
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
            onChange={(event) => onChange({ include: event.currentTarget.checked })}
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
        {links.map(({ kind, label, other, reason }) => (
          <Stack key={`${kind}-${other}`} gap={2} data-testid={`note-import-link-${kind}`}>
            <Text size="xs" style={{ overflowWrap: "anywhere" }}>
              {label}{" "}
              <Anchor
                component="button"
                type="button"
                size="xs"
                ta="start"
                onClick={() => showProposal(other)}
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
          <ProposalPicture number={proposal.picture} picture={picture} />
        )}
        {editing ? (
          <ProposalEditor
            proposal={proposal}
            onDone={(patch) => {
              onChange(patch);
              setEditing(false);
            }}
            onCancel={() => setEditing(false)}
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
                onClick={() => setEditing(true)}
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
}

/**
 * The document's picture a proposal speaks about (plan 5c, V2): small, to open larger, or a line
 * saying it cannot be read.
 */
function ProposalPicture({ number, picture }: { number: number; picture: DocumentPicture }) {
  const { t } = useTranslation();
  const [large, setLarge] = useState(false);
  const alt = t("Coach.Import.Picture.Alt", { number });
  return (
    <div className={classes.notebookDialogPreviewRow} data-testid="note-import-picture">
      {picture.status === "readable" ? (
        <PictureThumbnail
          src={picture.dataUrl}
          alt={alt}
          showLargerLabel={t("Coach.Notebook.Picture.ShowLarger")}
          open={large}
          onOpenChange={setLarge}
          thumbnailTestId="note-import-picture-thumbnail"
          largeTestId="note-import-picture-large"
        />
      ) : (
        <Text size="sm" c="dimmed" data-testid="note-import-picture-not-readable">
          {t("Coach.Import.Picture.NotReadable", { number })}
        </Text>
      )}
    </div>
  );
}

/**
 * The review's own small editor: title, body, group and kind, checked against the notebook's
 * bounds. A change that breaks one is not taken; the reason stands beside the field.
 */
function ProposalEditor({
  proposal,
  onDone,
  onCancel,
}: {
  proposal: ImportProposal;
  onDone: (patch: ProposalPatch) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [kind, setKind] = useState<ImportKind>(proposal.kind);
  const [title, setTitle] = useState(proposal.title);
  const [body, setBody] = useState(proposal.body);
  const [group, setGroup] = useState(proposal.group ?? "");
  const { errors } = prepareNotebookDraft({ title, body, group, source: "" });
  const invalid = hasNotebookDraftErrors(errors);

  return (
    <Stack gap="xs" data-testid="note-import-editor">
      <SegmentedControl
        size="xs"
        value={kind}
        onChange={(value) => setKind(value as ImportKind)}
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
        onChange={(event) => setTitle(event.currentTarget.value)}
        error={formatNotebookFieldError(t, errors.title)}
        data-testid="note-import-editor-title"
      />
      <Textarea
        label={t("Coach.Notebook.Dialog.BodyLabel")}
        autosize
        minRows={3}
        maxRows={12}
        value={body}
        onChange={(event) => setBody(event.currentTarget.value)}
        error={formatNotebookFieldError(t, errors.body)}
        data-testid="note-import-editor-body"
      />
      <TextInput
        label={t("Coach.Notebook.Dialog.GroupLabel")}
        value={group}
        onChange={(event) => setGroup(event.currentTarget.value)}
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
          onClick={() =>
            onDone({
              kind,
              title: title.trim(),
              body,
              group: group.trim() === "" ? null : group.trim(),
            })
          }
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
    run.dropped === 0 &&
    picturesLeftOut === 0
  ) {
    return null;
  }
  return (
    <Paper variant="inset" withBorder radius="lg" p="sm" data-testid="note-import-not-imported">
      <Stack gap="xs">
        <Title order={3} size="h5">
          {t("Coach.Import.Review.NotImported")}
        </Title>
        {run.leftOut.map(({ part, lines }) => (
          <Stack key={part} gap={2} data-testid="note-import-left-out">
            <Text size="xs" fw={500}>
              {t("Coach.Import.Review.PartLabel", { number: part + 1 })}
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
              parts: run.notRead.map((part) => part + 1).join(", "),
            })}
          </Text>
        )}
        {run.dropped > 0 && (
          <Text size="sm" data-testid="note-import-dropped">
            {t("Coach.Import.Review.Dropped", { count: run.dropped })}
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
