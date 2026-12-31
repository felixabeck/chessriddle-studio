import type { ReactNode } from "react";
import { CoachText } from "@/components/panels/coach/CoachText";
import { HelpTargetLink } from "../HelpTargetLink";
import type { HelpTargetActions, HelpTargetEntry } from "../targets";
import { type GuideList, parseGuideBlocks, parseGuideInline, parseInlineCode } from "./guideBody";
import classes from "./GuidePage.module.css";

function StructuredList({
  list,
  renderInline,
}: {
  list: GuideList;
  renderInline: (text: string) => ReactNode;
}) {
  const ListTag = list.kind === "ordered-list" ? "ol" : "ul";
  return (
    <ListTag className={classes.list}>
      {list.items.map((item, index) => (
        // The written number: a note's "12. Nf3" is a move, not the first step of a list.
        <li key={index} className={classes.listItem} value={item.number}>
          {renderInline(item.text)}
          {item.children?.map((child, childIndex) => (
            <StructuredList key={childIndex} list={child} renderInline={renderInline} />
          ))}
        </li>
      ))}
    </ListTag>
  );
}

function StructuredTextBlocks({
  body,
  renderInline,
  className,
}: {
  body: string;
  renderInline: (text: string) => ReactNode;
  className?: string;
}) {
  const blocks = parseGuideBlocks(body);
  return (
    <div className={className ? `${classes.topicBody} ${className}` : classes.topicBody}>
      {blocks.map((block, index) => {
        if (block.kind === "paragraph") {
          return (
            <p key={index} className={classes.paragraph}>
              {renderInline(block.text)}
            </p>
          );
        }
        return <StructuredList key={index} list={block} renderInline={renderInline} />;
      })}
    </div>
  );
}

function PlainInlineContent({ text }: { text: string }) {
  const segments = parseInlineCode(text);
  return (
    <>
      {segments.map((segment, index) =>
        segment.kind === "code" ? (
          <code key={index} className={classes.inlineCode}>
            {segment.text}
          </code>
        ) : (
          <CoachText key={index} text={segment.text} />
        ),
      )}
    </>
  );
}

/**
 * Text-only renderer for user-authored entry bodies (e.g. Coach notebook). Shares the Guide's
 * block and inline emphasis/code parser without resolving Guide link targets or HTML.
 */
export function PlainMarkupBody({ body, className }: { body: string; className?: string }) {
  return (
    <StructuredTextBlocks
      body={body}
      className={className}
      renderInline={(text) => <PlainInlineContent text={text} />}
    />
  );
}

function InlineContent({
  text,
  targets,
  fallbackTargets,
  targetActions,
}: {
  text: string;
  targets: ReadonlyMap<string, HelpTargetEntry>;
  fallbackTargets: ReadonlyMap<string, HelpTargetEntry>;
  targetActions: HelpTargetActions;
}) {
  const segments = parseGuideInline(text, targets, fallbackTargets);
  return (
    <>
      {segments.map((segment, index) => {
        switch (segment.kind) {
          case "link":
            return <HelpTargetLink key={index} entry={segment.entry} actions={targetActions} />;
          case "plain":
            return <span key={index}>{segment.text}</span>;
          case "code":
            return (
              <code key={index} className={classes.inlineCode}>
                {segment.text}
              </code>
            );
          case "text":
            return <CoachText key={index} text={segment.text} />;
        }
      })}
    </>
  );
}

/**
 * Text-only renderer for a resolved help topic body. Renders paragraphs, unordered lists,
 * ordered lists, inline code, emphasis via `CoachText`, and links via `HelpTargetLink`.
 */
export function GuideTopicBody({
  body,
  targets,
  fallbackTargets,
  targetActions,
}: {
  body: string;
  targets: ReadonlyMap<string, HelpTargetEntry>;
  fallbackTargets: ReadonlyMap<string, HelpTargetEntry>;
  targetActions: HelpTargetActions;
}) {
  return (
    <StructuredTextBlocks
      body={body}
      renderInline={(text) => (
        <InlineContent
          text={text}
          targets={targets}
          fallbackTargets={fallbackTargets}
          targetActions={targetActions}
        />
      )}
    />
  );
}
