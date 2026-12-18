import { Radio } from "@mantine/core";
import cx from "clsx";
import type { Color, Role } from "chessops";
import { useTranslation } from "react-i18next";
import PieceComponent from "@/components/common/Piece";
import outline from "@/components/common/pieceOutline.module.css";
import type { EndgameFamily } from "@/bindings";
import classes from "./EndgameTraining.module.css";
import { familyLabel } from "./endgameLabels";

/**
 * The material each endgame is about, kings included, the way endgame books write it (KRP–KR).
 * The stronger side is always drawn White and on the left: the card names the endgame, the
 * Role and Color choices below it say which side the trainee plays (Felix, 2026-12-18).
 */
const FAMILY_MATERIAL: Record<EndgameFamily, { stronger: Role[]; weaker: Role[] }> = {
  kingPawnKing: { stronger: ["king", "pawn"], weaker: ["king"] },
  queenPawn: { stronger: ["king", "queen"], weaker: ["king", "pawn"] },
  rookPawn: { stronger: ["king", "rook"], weaker: ["king", "pawn"] },
  bishopKnightMate: { stronger: ["king", "bishop", "knight"], weaker: ["king"] },
  queenRook: { stronger: ["king", "queen"], weaker: ["king", "rook"] },
  rookPawnRook: { stronger: ["king", "rook", "pawn"], weaker: ["king", "rook"] },
};

const PIECE_SIZE = "1.75rem";

/** The endgames as cards that are always in view, each showing the pieces on the board. */
export default function EndgameFamilyPicker({
  families,
  value,
  onChange,
}: {
  families: EndgameFamily[];
  value: EndgameFamily;
  onChange: (family: EndgameFamily) => void;
}) {
  const { t } = useTranslation();
  return (
    <Radio.Group
      label={t("Endgames.FamilyLabel")}
      value={value}
      // A card calls onChange on every click: the checked one must not clear technique and level.
      onChange={(next) => next !== value && onChange(next as EndgameFamily)}
      classNames={{ label: classes.familyLabel }}
    >
      <div className={classes.families}>
        {families.map((family) => (
          <Radio.Card
            key={family}
            value={family}
            radius="sm"
            className={classes.family}
            tabIndex={family === value ? 0 : -1}
            data-endgame-family={family}
          >
            <span className={classes.material} aria-hidden>
              <Pieces color="white" roles={FAMILY_MATERIAL[family].stronger} />
              <span className={classes.materialSeparator}>–</span>
              <Pieces color="black" roles={FAMILY_MATERIAL[family].weaker} />
            </span>
            <span className={classes.familyName}>{familyLabel(family, t)}</span>
          </Radio.Card>
        ))}
      </div>
    </Radio.Group>
  );
}

function Pieces({ color, roles }: { color: Color; roles: Role[] }) {
  return (
    <span
      className={cx(classes.pieces, color === "black" && outline.blackPieces)}
      data-endgame-family-side={color}
    >
      {roles.map((role) => (
        <PieceComponent key={role} piece={{ color, role }} size={PIECE_SIZE} />
      ))}
    </span>
  );
}
