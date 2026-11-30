import { DEFAULT_MODEL } from "./chat"

export { DEFAULT_MODEL }

const MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/

/** 게이트에 보낼 모델 별칭을 검사한다. 잘못된 값은 null. */
export function normalizeModelId(raw: string | undefined | null): string | null {
  const value = (raw ?? "").trim()
  if (!value || !MODEL_ID_RE.test(value)) return null
  return value
}
