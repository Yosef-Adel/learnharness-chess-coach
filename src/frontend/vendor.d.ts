/* Minimal typings for cm-chessboard (plain ES modules without bundled types). */
declare module "cm-chessboard/src/Chessboard.js" {
  export const COLOR: { white: "w"; black: "b" };
  export const INPUT_EVENT_TYPE: {
    moveInputStarted: string;
    movingOverSquare: string;
    validateMoveInput: string;
    moveInputCanceled: string;
    moveInputFinished: string;
  };
  export const BORDER_TYPE: { none: string; thin: string; frame: string };
  export class Chessboard {
    constructor(context: HTMLElement, props?: Record<string, unknown>);
    setPosition(fen: string, animated?: boolean): Promise<void>;
    setOrientation(colour: string, animated?: boolean): Promise<void>;
    enableMoveInput(handler: (event: any) => unknown, colour?: string | undefined): void;
    disableMoveInput(): void;
    destroy(): void;
  }
}
declare module "cm-chessboard/src/extensions/arrows/Arrows.js" {
  export const ARROW_TYPE: Record<"default" | "success" | "secondary" | "warning" | "info" | "danger", { class: string }>;
  export class Arrows {}
}
declare module "cm-chessboard/src/extensions/markers/Markers.js" {
  export const MARKER_TYPE: Record<string, { class: string; slice: string }>;
  export class Markers {}
}
declare module "cm-chessboard/src/extensions/promotion-dialog/PromotionDialog.js" {
  export class PromotionDialog {}
}

declare module "cm-chessboard/src/extensions/accessibility/Accessibility.js" {
  export class Accessibility {}
}
