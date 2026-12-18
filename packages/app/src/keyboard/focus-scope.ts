import type { KeyboardFocusScope } from "./internal/key-event";

// Controls that move a selection with modified arrows too, such as Shift or Cmd with an arrow.
const SELECTION_CONTROLS = [
  "input",
  "select",
  "textarea",
  '[contenteditable]:not([contenteditable="false"])',
  '[role="grid"]',
];
// Controls that move a roving focus with the plain arrows only.
const ROVING_CONTROLS = [
  '[role="tab"]',
  '[role="menuitem"]',
  '[role="option"]',
  '[role="radio"]',
  '[role="slider"]',
];

/**
 * Controls that move with the arrow keys themselves, so a plain arrow pressed in one belongs to it.
 * Buttons, links and switches do not, so after a click on a header button the arrows still move
 * between pinned grid cells.
 */
export const ARROW_OWNING_CONTROL_SELECTOR = [...SELECTION_CONTROLS, ...ROVING_CONTROLS].join(",");

/** The arrow-owning controls that a modified arrow belongs to as well. */
const SELECTION_OWNING_CONTROL_SELECTOR = SELECTION_CONTROLS.join(",");

function isElement(value: unknown): value is Element {
  return typeof Element !== "undefined" && value instanceof Element;
}

function getFocusCandidateElements(target: EventTarget | null): Element[] {
  const candidates: Element[] = [];
  const pushUnique = (element: Element | null) => {
    if (!element || candidates.includes(element)) {
      return;
    }
    candidates.push(element);
  };

  if (isElement(target)) {
    pushUnique(target);
  }

  if (typeof Node !== "undefined" && target instanceof Node) {
    pushUnique(isElement(target.parentElement) ? target.parentElement : null);
  }

  if (typeof document !== "undefined" && isElement(document.activeElement)) {
    pushUnique(document.activeElement);
  }

  return candidates;
}

export function resolveKeyboardFocusScope(input: {
  target: EventTarget | null;
  commandCenterOpen: boolean;
  /** The key pressed is an arrow: a control that moves a selection with it owns the key like a text field. */
  arrowKey?: boolean;
}): KeyboardFocusScope {
  const { target, commandCenterOpen, arrowKey = false } = input;
  const candidates = getFocusCandidateElements(target);
  if (candidates.length === 0) {
    return commandCenterOpen ? "command-center" : "other";
  }

  if (
    candidates.some((element) =>
      Boolean(element.closest("[data-testid='terminal-surface']") || element.closest(".xterm")),
    )
  ) {
    return "terminal";
  }

  if (
    commandCenterOpen &&
    candidates.some((element) =>
      Boolean(
        element.closest("[data-testid='command-center-panel']") ||
        element.closest("[data-testid='command-center-input']"),
      ),
    )
  ) {
    return "command-center";
  }

  if (
    candidates.some((element) => Boolean(element.closest("[data-testid='message-input-root']")))
  ) {
    return "message-input";
  }

  if (
    candidates.some((element) => {
      const editable = element as HTMLElement;
      if (editable.isContentEditable) {
        return true;
      }
      if (arrowKey && element.closest(SELECTION_OWNING_CONTROL_SELECTOR)) {
        return true;
      }
      const tag = element.tagName.toLowerCase();
      return tag === "input" || tag === "textarea" || tag === "select";
    })
  ) {
    return commandCenterOpen ? "command-center" : "editable";
  }

  return commandCenterOpen ? "command-center" : "other";
}

/** Whether keyboard focus is inside a terminal surface right now. */
export function isTerminalSurfaceFocused(): boolean {
  return (
    typeof document !== "undefined" &&
    resolveKeyboardFocusScope({ target: document.activeElement, commandCenterOpen: false }) ===
      "terminal"
  );
}
