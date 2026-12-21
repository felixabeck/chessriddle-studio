import { Fragment } from "react";
import classes from "./MoveTokens.module.css";

/**
 * A numbered line of moves that wraps only between moves: a move such as `O-O` never breaks at
 * its hyphen. The text stays the same.
 */
export function MoveTokens({ text }: { text: string }) {
  return text.split(" ").map((token, index) => (
    <Fragment key={index}>
      {index > 0 && " "}
      <span className={classes.moveToken}>{token}</span>
    </Fragment>
  ));
}
