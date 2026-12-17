import { useAtom } from "jotai";
import { boardBorderColorAtom } from "@/state/atoms";
import { BOARD_BORDER_PRESETS } from "@/state/boardSurround";
import HexColorInput from "./HexColorInput";

export default function BoardBorderColorInput() {
  const [color, setColor] = useAtom(boardBorderColorAtom);
  return <HexColorInput color={color} onChange={setColor} presets={BOARD_BORDER_PRESETS} />;
}
