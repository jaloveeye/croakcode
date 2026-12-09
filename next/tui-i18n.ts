/** TUI UI 언어. 모델 대화 본문이 아니라 메뉴·힌트·상태 라벨에 쓴다. */
export type TuiLanguage = "ko" | "en"

export function isTuiLanguage(value: unknown): value is TuiLanguage {
  return value === "ko" || value === "en"
}

/** 설정이 없으면 환경 변수와 로캘을 보고, 기본은 한국어다. */
export function detectTuiLanguage(value?: unknown): TuiLanguage {
  if (isTuiLanguage(value)) return value
  const raw = (
    process.env.CROAKCODE_TUI_LANG ||
    process.env.CROAKCODE_LANG ||
    process.env.LC_ALL ||
    process.env.LC_MESSAGES ||
    process.env.LANG ||
    ""
  ).toLowerCase()
  if (raw.startsWith("en")) return "en"
  return "ko"
}

export function tuiText(language: TuiLanguage, ko: string, en: string): string {
  return language === "en" ? en : ko
}

/** which-key/키바인드 패널에 보여 줄 영어 설명. 없는 항목은 한국어 설명을 유지한다. */
const KEYBIND_EN: Record<string, string> = {
  app_exit: "Abort the session and close the TUI",
  input_submit: "Send the prompt",
  input_newline: "Insert a newline in the prompt",
  session_abort: "Abort the running request and keep the session",
  input_backspace: "Delete the character before the cursor",
  input_delete: "Delete the character after the cursor",
  input_delete_or_exit: "Delete after the cursor, or exit when empty",
  input_move_left: "Move the cursor left",
  input_move_right: "Move the cursor right",
  input_home: "Move to the start of the input",
  input_end: "Move to the end of the input",
  input_clear_after: "Clear after the cursor",
  input_clear_before: "Clear before the cursor",
  history_prev: "Previous input",
  history_next: "Next input",
  messages_page_up: "Scroll the conversation up a page",
  messages_page_down: "Scroll the conversation down a page",
  completion_accept: "Accept the completion suggestion",
  permission_mode_toggle: "Toggle automatic permission approval",
  agent_cycle: "Switch to the next agent role",
  session_share: "Request session sharing",
  session_unshare: "Stop sharing the session",
  messages_copy: "Copy the last assistant message",
  session_copy: "Copy the session transcript",
  display_thinking: "Expand or collapse the AI work log",
  sidebar_toggle: "Open or close the sidebar",
  which_key_toggle: "Open or close the which-key panel",
  which_key_close: "Close the which-key panel",
  which_key_scroll_up: "Scroll which-key up one line",
  which_key_scroll_down: "Scroll which-key down one line",
  which_key_page_up: "Scroll which-key up a page",
  which_key_page_down: "Scroll which-key down a page",
  image_paste: "Attach an image from the clipboard",
  palette_open: "Open the command palette",
  stash_save: "Stash the current input",
  stash_pop: "Restore the last stashed input",
  stash_list: "Open the stash list",
  input_editor: "Edit the input in $VISUAL/$EDITOR",
  viewer_close: "Close the viewer",
  viewer_scroll_down: "Scroll the viewer down one line",
  viewer_scroll_up: "Scroll the viewer up one line",
  viewer_page_down: "Scroll the viewer down a page",
  viewer_page_up: "Scroll the viewer up a page",
  dialog_close: "Close the dialog",
  dialog_select: "Select the dialog item",
  dialog_up: "Move the dialog selection up",
  dialog_down: "Move the dialog selection down",
  dialog_page_up: "Scroll the dialog up a page",
  dialog_page_down: "Scroll the dialog down a page",
}

export function keybindDescription(language: TuiLanguage, action: string, fallback: string): string {
  return language === "en" ? (KEYBIND_EN[action] ?? fallback) : fallback
}
