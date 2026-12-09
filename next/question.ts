/**
 * 모델이 사용자에게 직접 질문하고 선택지를 받는 `question` 도구.
 *
 * 입력 UI(REPL/TUI)는 세션이 `ask` 콜백으로 제공한다. 이 파일은 스키마 검증,
 * 질문 표시 형식, 번호/라벨/직접 입력 해석만 담당해 테스트하기 쉽게 둔다.
 */

export type QuestionProgress = { index: number; total: number }
export type Ask = (prompt: string, question?: Question, progress?: QuestionProgress) => Promise<string>

export type QuestionOption = {
  label: string
  description?: string
}

export type Question = {
  question: string
  header?: string
  options: QuestionOption[]
  multiple: boolean
  custom: boolean
}

const MAX_QUESTIONS = 5
const MAX_OPTIONS = 8
const MAX_QUESTION_LEN = 500
const MAX_HEADER_LEN = 50
const MAX_LABEL_LEN = 80
const MAX_DESCRIPTION_LEN = 200

type Parsed = { questions: Question[] } | { error: string }

/** `question` 도구 인자를 검증한다. 잘못된 값은 모델이 고칠 수 있게 오류 문자열로 돌려준다. */
export function parseQuestionArgs(raw: unknown): Parsed {
  if (!Array.isArray(raw)) return { error: "오류: questions 는 배열이어야 한다" }
  if (raw.length < 1 || raw.length > MAX_QUESTIONS) {
    return { error: `오류: 질문은 1~${MAX_QUESTIONS}개여야 한다` }
  }
  const questions: Question[] = []
  for (let index = 0; index < raw.length; index++) {
    const item = raw[index]
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return { error: `오류: ${index + 1}번째 질문이 객체가 아니다` }
    }
    const value = item as Record<string, unknown>
    if (typeof value.question !== "string" || !value.question.trim()) {
      return { error: `오류: ${index + 1}번째 질문 내용이 비어 있다` }
    }
    const question = value.question.trim()
    if (question.length > MAX_QUESTION_LEN) {
      return { error: `오류: ${index + 1}번째 질문이 너무 길다(최대 ${MAX_QUESTION_LEN}자)` }
    }
    let header: string | undefined
    if (value.header !== undefined) {
      if (typeof value.header !== "string") return { error: `오류: ${index + 1}번째 header 가 문자열이 아니다` }
      header = value.header.trim() || undefined
      if ((header?.length ?? 0) > MAX_HEADER_LEN) {
        return { error: `오류: ${index + 1}번째 header 가 너무 길다(최대 ${MAX_HEADER_LEN}자)` }
      }
    }
    if (value.options !== undefined && !Array.isArray(value.options)) {
      return { error: `오류: ${index + 1}번째 options 가 배열이 아니다` }
    }
    const rawOptions = Array.isArray(value.options) ? value.options : []
    if (rawOptions.length > MAX_OPTIONS) {
      return { error: `오류: 선택지는 최대 ${MAX_OPTIONS}개다` }
    }
    const options: QuestionOption[] = []
    for (let optionIndex = 0; optionIndex < rawOptions.length; optionIndex++) {
      const option = rawOptions[optionIndex]
      if (!option || typeof option !== "object" || Array.isArray(option)) {
        return { error: `오류: ${index + 1}번째 질문의 ${optionIndex + 1}번째 선택지가 객체가 아니다` }
      }
      const opt = option as Record<string, unknown>
      if (typeof opt.label !== "string" || !opt.label.trim()) {
        return { error: `오류: ${index + 1}번째 질문의 ${optionIndex + 1}번째 선택지 라벨이 비어 있다` }
      }
      const label = opt.label.trim()
      if (label.length > MAX_LABEL_LEN) {
        return { error: `오류: 선택지 라벨이 너무 길다(최대 ${MAX_LABEL_LEN}자)` }
      }
      if (options.some((existing) => existing.label.toLowerCase() === label.toLowerCase())) {
        return { error: `오류: 선택지 라벨이 중복된다: ${label}` }
      }
      let description: string | undefined
      if (opt.description !== undefined) {
        if (typeof opt.description !== "string") {
          return { error: `오류: 선택지 설명이 문자열이 아니다: ${label}` }
        }
        description = opt.description.trim() || undefined
        if ((description?.length ?? 0) > MAX_DESCRIPTION_LEN) {
          return { error: `오류: 선택지 설명이 너무 길다(최대 ${MAX_DESCRIPTION_LEN}자): ${label}` }
        }
      }
      options.push({ label, ...(description ? { description } : {}) })
    }
    const multiple = value.multiple === true
    if (value.multiple !== undefined && typeof value.multiple !== "boolean") {
      return { error: `오류: ${index + 1}번째 multiple 이 불리언이 아니다` }
    }
    const custom = value.custom === undefined ? true : value.custom === true
    if (value.custom !== undefined && typeof value.custom !== "boolean") {
      return { error: `오류: ${index + 1}번째 custom 이 불리언이 아니다` }
    }
    if (!custom && options.length === 0) {
      return { error: `오류: ${index + 1}번째 질문은 선택지가 없으면 custom 을 끌 수 없다` }
    }
    questions.push({ question, ...(header ? { header } : {}), options, multiple, custom })
  }
  return { questions }
}

/** 사용자에게 보여줄 질문 본문. 선택지와 입력 방법을 함께 적는다. */
export function formatQuestionPrompt(question: Question, index: number, total: number): string {
  const lines = [`[질문 ${index + 1}/${total}]${question.header ? ` ${question.header}` : ""}`, question.question]
  question.options.forEach((option, optionIndex) => {
    lines.push(`  ${optionIndex + 1}. ${option.label}${option.description ? ` — ${option.description}` : ""}`)
  })
  if (question.custom && question.options.length > 0) {
    lines.push(`  ${question.options.length + 1}. 직접 입력`)
  }
  if (question.multiple) {
    lines.push("답변: 번호나 라벨을 쉼표로 구분해 입력하세요.")
  } else if (question.options.length > 0) {
    lines.push(question.custom ? "답변: 번호, 라벨 또는 직접 입력." : "답변: 번호 또는 라벨.")
  } else {
    lines.push("답변을 입력하세요.")
  }
  return lines.join("\n")
}

type Resolved = { answer: string } | { error: string }

/** 한 질문에 대한 입력을 번호/라벨/직접 입력으로 해석한다. */
export function resolveQuestionAnswer(question: Question, raw: string): Resolved {
  const answer = raw.trim()
  if (!answer) return { answer: "응답 없음" }
  const pick = (token: string): Resolved | null => {
    const number = /^\d+$/.test(token) ? Number(token) : 0
    if (number >= 1 && number <= question.options.length) {
      return { answer: question.options[number - 1]!.label }
    }
    const label = question.options.find((option) => option.label.toLowerCase() === token.toLowerCase())
    if (label) return { answer: label.label }
    return null
  }

  if (question.multiple) {
    const tokens = answer.split(/\s*[,;]\s*/).filter(Boolean)
    const picked: string[] = []
    for (const token of tokens) {
      const found = pick(token)
      if (found && "answer" in found) {
        if (!picked.includes(found.answer)) picked.push(found.answer)
        continue
      }
      if (question.custom) {
        if (!picked.includes(token)) picked.push(token)
        continue
      }
      return { error: `선택지에 없는 답이다: ${token}` }
    }
    return { answer: picked.join(", ") || "응답 없음" }
  }

  const found = pick(answer)
  if (found) return found
  if (question.custom) return { answer }
  return { error: `선택지에 없는 답이다: ${answer}` }
}

export type QuestionRequest = {
  question: Question
  index: number
  total: number
}

export type AskedQuestion = {
  question: string
  header?: string
  answer: string
}

export type AskOutcome =
  | { error: string; text?: undefined; answers?: undefined }
  | { error?: undefined; text: string; answers: AskedQuestion[] }

/**
 * 질문을 순서대로 물어 구조화된 응답과 도구 결과 문자열을 함께 만든다.
 * 선택지가 있는데 잘못 입력하면 두 번 더 다시 묻는다.
 */
export async function askQuestionsOutcome(raw: unknown, ask: Ask): Promise<AskOutcome> {
  const parsed = parseQuestionArgs(raw)
  if ("error" in parsed) return { error: parsed.error }
  const lines: string[] = []
  const answers: AskedQuestion[] = []
  for (let index = 0; index < parsed.questions.length; index++) {
    const question = parsed.questions[index]!
    const base = formatQuestionPrompt(question, index, parsed.questions.length)
    let prompt = base
    let resolved: Resolved | null = null
    for (let attempt = 0; attempt < 3; attempt++) {
      let reply: string
      try {
        reply = await ask(prompt, question, { index, total: parsed.questions.length })
      } catch {
        return { error: "오류: 질문에 대한 응답을 받지 못했다" }
      }
      resolved = resolveQuestionAnswer(question, reply)
      if ("answer" in resolved) break
      prompt = `${base}\n(다시) ${resolved.error}`
    }
    if (!resolved || "error" in resolved) return { error: `오류: ${resolved?.error ?? "응답을 받지 못했다"}` }
    const prefix = question.header ? `${question.header}: ` : ""
    lines.push(`${index + 1}. ${prefix}${question.question} => ${resolved.answer}`)
    answers.push({ question: question.question, ...(question.header ? { header: question.header } : {}), answer: resolved.answer })
  }
  return { text: `사용자 응답:\n${lines.join("\n")}`, answers }
}

/** 질문 도구가 모델에 돌려줄 최종 문자열. */
export async function askQuestions(raw: unknown, ask: Ask): Promise<string> {
  const outcome = await askQuestionsOutcome(raw, ask)
  return outcome.error ?? outcome.text
}
